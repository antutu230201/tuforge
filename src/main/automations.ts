// 定时任务（自动化）：到点唤醒线程跑任务。
// 只有应用开着才会触发；关着的时候错过的，下次启动按规则补跑（见 schedule.ts 的 nextRunAt）。
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import type { AppEvent, Automation, AutomationInput, ThreadState } from '../shared/types'
import { isValidSchedule, nextRunAt } from '../agent/schedule'
import type { RunManager } from './run-manager'
import { writeFileAtomic } from './store'

/** 多久检查一次有没有到点的任务 */
export const TICK_MS = 15_000

export class AutomationStore {
  private items: Automation[]

  /** now 可注入（测试用），默认读系统时钟 */
  constructor(
    private readonly file: string,
    private now: () => number = Date.now
  ) {
    this.items = this.read()
  }

  private read(): Automation[] {
    try {
      if (!existsSync(this.file)) return []
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as unknown
      if (!Array.isArray(raw)) return []
      // 计划本身不合法的（比如手改坏了文件）直接不带起来，免得每次检查都报错
      return (raw as Automation[]).filter((a) => a && typeof a.id === 'string' && isValidSchedule(a.schedule))
    } catch {
      return []
    }
  }

  private persist(): void {
    writeFileAtomic(this.file, JSON.stringify(this.items, null, 2))
  }

  all(): Automation[] {
    return this.items.map((a) => ({ ...a, schedule: { ...a.schedule } }))
  }

  get(id: string): Automation | undefined {
    return this.all().find((a) => a.id === id)
  }

  private find(id: string): Automation | undefined {
    return this.items.find((a) => a.id === id)
  }

  /** 新建或修改。校验不过会抛错 */
  save(input: AutomationInput): Automation {
    const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : ''
    if (!prompt) throw new Error('请填写到点要执行的任务')
    const schedule = input.schedule
    // 具体的原因放在前面说，比笼统的"计划不合法"好懂
    if (schedule?.kind === 'interval' && !(schedule.minutes >= 1)) throw new Error('间隔至少 1 分钟')
    if (!isValidSchedule(schedule)) throw new Error('定时计划不合法，请检查时间')
    if (schedule.kind === 'once' && new Date(schedule.at).getTime() <= this.now()) {
      throw new Error('一次性任务的时间已经过了，请选一个将来的时间')
    }
    const existing = input.id ? this.find(input.id) : undefined
    const wasEnabled = existing?.enabled ?? false
    const automation: Automation = {
      id: existing?.id ?? randomUUID(),
      // 不写名字就用任务内容的前 24 个字
      name: (typeof input.name === 'string' ? input.name : '').trim() || prompt.slice(0, 24),
      prompt,
      sessionId: typeof input.sessionId === 'string' ? input.sessionId : '',
      schedule,
      isolation: input.isolation,
      enabled: Boolean(input.enabled),
      createdAt: existing?.createdAt ?? this.now(),
      lastRunAt: existing?.lastRunAt,
      nextRunAt: undefined,
      runCount: existing?.runCount ?? 0,
      lastResult: existing?.lastResult
    }
    // 从"关"变成"开"：计时从现在起算，不然"每 30 分钟"的任务一打开就立刻跑
    if (input.enabled && !wasEnabled && automation.schedule.kind === 'interval') automation.createdAt = this.now()
    if (existing) this.items[this.items.indexOf(existing)] = automation
    else this.items.push(automation)
    this.persist()
    return automation
  }

  remove(id: string): boolean {
    const index = this.items.findIndex((a) => a.id === id)
    if (index < 0) return false
    this.items.splice(index, 1)
    this.persist()
    return true
  }

  /** 记录下次运行时间（null 表示不会再运行）；值没变就不用保存 */
  setNextRun(id: string, next: number | null): void {
    const item = this.find(id)
    if (!item || item.nextRunAt === next) return
    item.nextRunAt = next === null ? undefined : next
    this.persist()
  }

  /** 一次性任务错过太久，不会再跑了：关掉它并说明原因 */
  expire(id: string): boolean {
    const item = this.find(id)
    if (!item) return false
    item.enabled = false
    item.nextRunAt = undefined
    item.lastResult = '错过了设定的时间（超过 24 小时），没有运行'
    this.persist()
    return true
  }

  /** 触发了一次运行 */
  markStarted(id: string, now: number, result: string): void {
    const item = this.find(id)
    if (!item) return
    item.lastRunAt = now
    item.runCount += 1
    item.lastResult = result
    this.persist()
  }

  /** 触发了但没能启动。同样记下时间，避免每 15 秒重试一次 */
  markFailed(id: string, now: number, reason: string): void {
    const item = this.find(id)
    if (!item) return
    item.lastRunAt = now
    item.lastResult = `没能启动：${reason}`
    this.persist()
  }

  /** 一次运行结束了 */
  markFinished(id: string, result: string): void {
    const item = this.find(id)
    if (!item) return
    item.lastResult = result
    this.persist()
  }
}

export interface SchedulerDeps {
  store: AutomationStore
  runs: RunManager
  emit: (event: AppEvent) => void
  /** 可注入的"现在"，测试用 */
  now?: () => number
}

export class Scheduler {
  private timer: ReturnType<typeof setInterval> | null = null
  private ticking = false
  /** 新开线程的任务：记下这次用的线程，运行结束后才能把结果写回对应的任务 */
  private fired = new Map<string, string>()

  constructor(private deps: SchedulerDeps) {}

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => void this.tick(), TICK_MS)
    void this.tick()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** 检查所有任务：更新下次运行时间，到点的启动起来 */
  async tick(): Promise<void> {
    if (this.ticking) return
    this.ticking = true
    try {
      const now = this.deps.now?.() ?? Date.now()
      let changed = false
      for (const automation of this.deps.store.all()) {
        if (!automation.enabled) continue
        let next = nextRunAt(automation.schedule, now, automation)
        if (next === null) {
          // 不会再运行了。跑过的一次性任务到此为止；错过太久的关掉并说明原因
          const at = automation.schedule.kind === 'once' ? new Date(automation.schedule.at).getTime() : 0
          if (at && (automation.lastRunAt ?? 0) < at) changed = this.deps.store.expire(automation.id) || changed
          continue
        }
        if (next <= now) {
          // 到点了（或者应用关着的时候欠了一轮）：先启动，再按"刚跑过"重算下一次
          await this.fire(automation, now, false)
          next = nextRunAt(automation.schedule, now, { createdAt: automation.createdAt, lastRunAt: now })
        }
        if (automation.nextRunAt !== next) {
          this.deps.store.setNextRun(automation.id, next)
          changed = true
        }
      }
      if (changed) this.deps.emit({ type: 'automations-changed' })
    } finally {
      this.ticking = false
    }
  }

  /** 手动"立即运行" */
  async runNow(id: string): Promise<boolean> {
    const automation = this.deps.store.get(id)
    if (!automation) return false
    await this.fire(automation, this.deps.now?.() ?? Date.now(), true)
    return true
  }

  /** 运行结束后把结果写回任务（由运行管理器的结束通知调用） */
  noteFinished(sessionId: string, state: ThreadState | undefined): void {
    for (const automation of this.deps.store.all()) {
      const mine = automation.sessionId ? automation.sessionId === sessionId : this.fired.get(sessionId) === automation.id
      if (!mine) continue
      if (state?.status === 'done') this.deps.store.markFinished(automation.id, '上次运行：已完成')
      else if (state) this.deps.store.markFinished(automation.id, `上次运行：${state.detail || '阻塞'}`)
    }
    this.fired.delete(sessionId)
    this.deps.emit({ type: 'automations-changed' })
  }

  private async fire(automation: Automation, now: number, manual: boolean): Promise<void> {
    const sessionId = automation.sessionId || randomUUID()
    if (!automation.sessionId) {
      // 新线程得先让界面知道，后面的事件才会落进列表里
      this.fired.set(sessionId, automation.id)
      this.deps.emit({ type: 'session-created', sessionId, title: automation.name })
    }
    const prompt = `【定时任务：${automation.name}】\n${automation.prompt}`
    try {
      await this.deps.runs.send(sessionId, prompt, undefined, { isolation: automation.isolation, title: automation.name })
      this.deps.store.markStarted(automation.id, now, manual ? '已手动启动，运行中' : '已启动，运行中')
    } catch (err) {
      this.fired.delete(sessionId)
      const reason = err instanceof Error ? err.message.split('\n')[0] : String(err)
      this.deps.store.markFailed(automation.id, now, reason)
      // 新开的线程没启动起来：让界面撤掉刚加的那个空线程，并且告诉用户为什么
      if (!automation.sessionId) this.deps.emit({ sessionId, type: 'thread-removed' })
      this.deps.emit({ type: 'toast', level: 'error', message: `定时任务「${automation.name}」没能启动：${reason}` })
    }
    this.deps.emit({ type: 'automations-changed' })
  }
}
