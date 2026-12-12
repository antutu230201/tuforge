// 定时任务：存储与校验、调度器的触发规则。时间全部由测试注入，不受真实钟点影响。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir, cleanup } from './helpers.mjs'
import { AutomationStore, Scheduler } from '../src/main/automations.ts'

const local = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi, 0, 0).getTime()
/** 固定的"现在"：2026-12-13 10:00 */
const T0 = local(2026, 12, 13, 10, 0)

/** 一个记录调用的假运行管理器。可以指定 send 抛什么错，模拟"线程正忙"等情况 */
function fakeRuns(events, { failWith } = {}) {
  const sent = []
  return {
    sent,
    send: async (sessionId, text, _image, options) => {
      if (failWith) throw new Error(failWith)
      sent.push({ sessionId, text, options })
      // 往事件流里也记一笔，用来断言"通知界面新建线程"发生在"发消息"之前
      events.push({ type: 'test:sent', sessionId })
    }
  }
}

function setup(t, { failWith, seeded } = {}) {
  const dir = tempDir('tuforge-automation-')
  t.after(() => cleanup(dir))
  const file = join(dir, 'automations.json')
  if (seeded) writeFileSync(file, JSON.stringify(seeded))
  let now = T0
  const clock = { set: (ts) => { now = ts } }
  const store = new AutomationStore(file, () => now)
  const events = []
  const runner = fakeRuns(events, { failWith })
  const scheduler = new Scheduler({ store, runs: runner, emit: (e) => events.push(e), now: () => now })
  return { file, store, events, clock, scheduler, runner }
}

const base = (overrides = {}) => ({
  name: '每日巡检', prompt: '看看有没有失败的测试', sessionId: '', schedule: { kind: 'daily', time: '09:00' }, enabled: true, ...overrides
})

/** 一条 9:00 的每日任务，早上 8:00 创建 */
const seededDaily = (overrides = {}) => ({
  id: 'daily', name: '每日巡检', prompt: '看看有没有失败的测试', sessionId: '', enabled: true,
  schedule: { kind: 'daily', time: '09:00' }, createdAt: local(2026, 12, 13, 8, 0), runCount: 0, ...overrides
})

test('保存与校验：必填项、时间、落盘', (t) => {
  const { store, file } = setup(t)
  assert.throws(() => store.save(base({ prompt: '   ' })), /请填写到点要执行的任务/)
  assert.throws(() => store.save(base({ schedule: { kind: 'daily', time: '25:00' } })), /定时计划不合法/)
  assert.throws(() => store.save(base({ schedule: { kind: 'interval', minutes: 0 } })), /至少 1 分钟/)
  assert.throws(() => store.save(base({ schedule: { kind: 'once', at: '2020-01-01T09:00' } })), /已经过了/)

  const saved = store.save(base())
  assert.match(saved.id, /^[0-9a-f-]{36}$/)
  assert.equal(saved.runCount, 0)
  const onDisk = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(onDisk.length, 1)
  assert.equal(onDisk[0].prompt, '看看有没有失败的测试')

  // 不写名字就用任务内容的前 24 个字
  assert.equal(store.save(base({ name: '' })).name, '看看有没有失败的测试')

  // 修改：保留 id、创建时间和运行记录
  store.markStarted(saved.id, T0, '已启动，运行中')
  const edited = store.save({ ...base({ name: '改名了' }), id: saved.id })
  assert.equal(edited.id, saved.id)
  assert.equal(edited.name, '改名了')
  assert.equal(edited.createdAt, saved.createdAt)
  assert.equal(edited.runCount, 1)
  assert.equal(edited.lastResult, '已启动，运行中')
  assert.equal(store.all().length, 2, '新增的那条和改过的这条都在')
  assert.equal(store.remove(saved.id), true)
  assert.equal(store.remove(saved.id), false)
})

test('重新打开：任务从磁盘读回来；计划坏了的那条不带起来', (t) => {
  const dir = tempDir('tuforge-automation-')
  t.after(() => cleanup(dir))
  const file = join(dir, 'automations.json')
  writeFileSync(file, JSON.stringify([
    seededDaily(),
    { ...seededDaily({ id: 'bad', schedule: { kind: 'daily', time: '不是时间' } }) },
    // 手改坏了文件的那条：只丢它自己，不能连累其它任务
    { id: 'incomplete', name: '缺了计划', prompt: 'x', enabled: true }
  ]))
  assert.deepEqual(new AutomationStore(file).all().map((a) => a.id), ['daily'])
  writeFileSync(file, '根本不是 JSON')
  assert.deepEqual(new AutomationStore(file).all(), [])
  writeFileSync(file, JSON.stringify({ 不是数组: true }))
  assert.deepEqual(new AutomationStore(file).all(), [])
})

test('从关变开：间隔任务的计时从现在起算，不会一打开就立刻跑', (t) => {
  const { store, runner, clock } = setup(t)
  // 早上 7:00 建了一个关着的"每 30 分钟"任务
  clock.set(local(2026, 12, 13, 7, 0))
  const created = store.save({ ...base({ schedule: { kind: 'interval', minutes: 30 } }), enabled: false })

  // 上午 11:00 把它打开：不应该立刻跑（上次运行时间是空的，创建时间是 7:00）
  clock.set(local(2026, 12, 13, 11, 0))
  store.save({ ...created, enabled: true })
  assert.equal(store.all()[0].createdAt, local(2026, 12, 13, 11, 0), '计时起点重置为打开的那一刻')

  // 关着的时候改内容，不动计时起点
  const off = store.save({ ...store.all()[0], enabled: false, name: 'x' })
  assert.equal(off.createdAt, local(2026, 12, 13, 11, 0))
  assert.equal(runner.sent.length, 0)
})

test('调度：每天 9:00 的任务，到点触发一次，之后排到明天', async (t) => {
  const h = setup(t, { seeded: [seededDaily()] })

  // 8:59：还没到点
  h.clock.set(local(2026, 12, 13, 8, 59))
  await h.scheduler.tick()
  assert.equal(h.runner.sent.length, 0)
  assert.equal(h.store.get('daily').nextRunAt, local(2026, 12, 13, 9, 0))

  // 9:00:07（调度有间隔，检查时通常已经过了点）：触发，并且当场就把下一次排好
  h.clock.set(local(2026, 12, 13, 9, 0) + 7 * 1000)
  await h.scheduler.tick()
  assert.equal(h.runner.sent.length, 1)
  assert.match(h.runner.sent[0].text, /^【定时任务：每日巡检】\n看看有没有失败的测试$/)
  assert.equal(h.store.get('daily').runCount, 1)
  assert.equal(h.store.get('daily').lastResult, '已启动，运行中')
  assert.equal(h.store.get('daily').nextRunAt, local(2026, 12, 14, 9, 0), '触发后立刻排到明天，而不是再等下一次检查')

  // 紧接着再检查一次不会重复触发
  h.clock.set(local(2026, 12, 13, 9, 0) + 30 * 1000)
  await h.scheduler.tick()
  assert.equal(h.runner.sent.length, 1)
  assert.equal(h.store.get('daily').nextRunAt, local(2026, 12, 14, 9, 0))
})

test('调度：一次性任务到点跑一次就结束，不会被当成"错过"', async (t) => {
  const h = setup(t, { seeded: [
    { id: 'once', name: '提醒', prompt: '发周报', sessionId: '', enabled: true, schedule: { kind: 'once', at: '2026-12-13T09:00' }, createdAt: local(2026, 12, 13, 8, 0), runCount: 0 }
  ] })
  // 8:30：还没到点
  h.clock.set(local(2026, 12, 13, 8, 30))
  await h.scheduler.tick()
  assert.equal(h.runner.sent.length, 0)
  assert.equal(h.store.get('once').nextRunAt, local(2026, 12, 13, 9, 0))

  // 到点：跑这一次
  h.clock.set(local(2026, 12, 13, 9, 0) + 2000)
  await h.scheduler.tick()
  assert.equal(h.runner.sent.length, 1)
  assert.equal(h.store.get('once').lastResult, '已启动，运行中')
  assert.equal(h.store.get('once').nextRunAt, undefined, '不会再有下一次')

  // 第二天再看：没有再跑，开关和结果都没被动过
  h.clock.set(local(2026, 12, 14, 10, 0))
  await h.scheduler.tick()
  assert.equal(h.runner.sent.length, 1)
  assert.equal(h.store.get('once').enabled, true)
  assert.equal(h.store.get('once').lastResult, '已启动，运行中')
})

test('调度：应用关着错过了，重新打开后补跑一次', async (t) => {
  const h = setup(t, { seeded: [seededDaily()] })
  // 中午 12:30 才打开应用
  h.clock.set(local(2026, 12, 13, 12, 30))
  await h.scheduler.tick()
  assert.equal(h.runner.sent.length, 1, '早上 9:00 那一轮补跑')
  assert.equal(h.store.get('daily').nextRunAt, local(2026, 12, 14, 9, 0), '补跑完排到明天')
})

test('调度：唤醒已有线程 vs 每次新开线程', async (t) => {
  const h = setup(t, { seeded: [
    seededDaily({ id: 'wake', sessionId: 'thread-1' }),
    seededDaily({ id: 'fresh', name: '独立任务', isolation: 'worktree' })
  ] })
  h.clock.set(local(2026, 12, 13, 9, 0) + 1000)
  await h.scheduler.tick()

  assert.equal(h.runner.sent.length, 2)
  assert.ok(h.runner.sent.some((s) => s.sessionId === 'thread-1'), '绑定了线程的任务直接发到那个线程')
  const fresh = h.runner.sent.find((s) => s.sessionId !== 'thread-1')
  assert.match(fresh.sessionId, /^[0-9a-f-]{36}$/, '没绑定线程的任务新开一个')
  assert.deepEqual(fresh.options, { isolation: 'worktree', title: '独立任务' }, '新线程带上工作环境和标题')

  // 顺序很重要：先通知界面新建线程，后面这个线程的事件才有地方落
  const created = h.events.findIndex((e) => e.type === 'session-created' && e.sessionId === fresh.sessionId)
  const sent = h.events.findIndex((e) => e.type === 'test:sent' && e.sessionId === fresh.sessionId)
  assert.ok(created >= 0 && created < sent)
  assert.equal(h.events.filter((e) => e.type === 'session-created').length, 1, '唤醒已有线程不需要新建')
})

test('调度：线程正忙启动失败时，记录原因，并且不会每 15 秒重试一次', async (t) => {
  const busy = '这个线程正在运行中，等它结束或者先停止'
  const h = setup(t, { failWith: busy, seeded: [seededDaily()] })
  h.clock.set(local(2026, 12, 13, 9, 0) + 1000)
  await h.scheduler.tick()
  assert.equal(h.store.get('daily').runCount, 0, '没启动成功不算一次运行')
  assert.match(h.store.get('daily').lastResult, /没能启动：这个线程正在运行中/)

  h.clock.set(local(2026, 12, 13, 9, 0) + 16 * 1000)
  await h.scheduler.tick()
  h.clock.set(local(2026, 12, 13, 9, 5))
  await h.scheduler.tick()
  assert.equal(h.store.get('daily').nextRunAt, local(2026, 12, 14, 9, 0), '失败后排到明天，而不是反复重试')
  assert.equal(h.runner.sent.length, 0)
})

test('调度：关着的任务不触发；一次性任务错过太久就关掉并说明原因，刚错过的补跑', async (t) => {
  const h = setup(t, { seeded: [
    seededDaily({ id: 'off', enabled: false }),
    { id: 'old', name: '三天前', prompt: '三天前的一次性任务', sessionId: '', enabled: true, schedule: { kind: 'once', at: '2026-12-10T09:00' }, createdAt: local(2026, 12, 10, 8, 0), runCount: 0 },
    { id: 'recent', name: '刚错过', prompt: '两小时前的一次性任务', sessionId: '', enabled: true, schedule: { kind: 'once', at: '2026-12-13T07:00' }, createdAt: local(2026, 12, 13, 6, 0), runCount: 0 }
  ] })
  h.clock.set(local(2026, 12, 13, 9, 0) + 1000)
  await h.scheduler.tick()

  assert.equal(h.runner.sent.length, 1)
  assert.match(h.runner.sent[0].text, /【定时任务：刚错过】\n两小时前的一次性任务/, '只有"刚错过"的那条补跑了')
  assert.equal(h.store.get('off').runCount, 0)
  assert.equal(h.store.get('old').enabled, false, '三天前的不再补跑，自动关掉')
  assert.match(h.store.get('old').lastResult, /错过了设定的时间/)
  assert.equal(h.store.get('recent').runCount, 1)
})

test('运行结束后把结果写回对应的任务', async (t) => {
  const h = setup(t, { seeded: [seededDaily({ id: 'wake', sessionId: 'thread-1' }), seededDaily({ id: 'fresh' })] })
  h.clock.set(local(2026, 12, 13, 9, 0) + 1000)
  await h.scheduler.tick()

  // 唤醒的线程跑完了
  h.scheduler.noteFinished('thread-1', { status: 'done' })
  assert.equal(h.store.get('wake').lastResult, '上次运行：已完成')
  assert.equal(h.store.get('fresh').lastResult, '已启动，运行中', '别的任务不受影响')

  // 新开的那个线程被停止了
  const freshSession = h.runner.sent.find((s) => s.sessionId !== 'thread-1').sessionId
  h.scheduler.noteFinished(freshSession, { status: 'blocked', detail: '已停止' })
  assert.equal(h.store.get('fresh').lastResult, '上次运行：已停止')

  // 结束通知只认自己触发的线程
  h.scheduler.noteFinished('thread-1', { status: 'blocked', detail: '达到最大步数' })
  assert.equal(h.store.get('wake').lastResult, '上次运行：达到最大步数')
  assert.equal(h.store.get('fresh').lastResult, '上次运行：已停止')
})

test('立即运行：不等到点，关着的任务也能手动跑', async (t) => {
  const h = setup(t, { seeded: [seededDaily({ id: 'off', enabled: false })] })
  assert.equal(await h.scheduler.runNow('off'), true)
  assert.equal(h.runner.sent.length, 1)
  assert.equal(h.store.get('off').enabled, false, '手动跑不会把任务打开')
  assert.equal(h.store.get('off').lastResult, '已手动启动，运行中')
  assert.equal(await h.scheduler.runNow('不存在'), false)
})
