// 定时任务面板：到点唤醒任务跑一遍。可以唤醒当前任务（接着之前的上下文），也可以每次新开一个。
import { useEffect, useMemo, useState } from 'react'
import { CalendarClock, CircleAlert, Pencil, Play, Trash2 } from 'lucide-react'
import type { Automation, AutomationInput, IsolationMode, Schedule } from '../../shared/types'
import { describeSchedule, formatNextRun, nextRunAt } from '../../agent/schedule'
import type { ThreadData } from '../logic/threads'
import { api, errorMessage } from '../api'
import {
  WEEKDAYS, emptyForm, formFromSchedule, scheduleFromForm, type ScheduleForm
} from '../logic/schedule-form'
import { formatAgo } from '../logic/format'
import { PanelShell } from './PanelShell'
import { Switch, useConfirm } from './ui'

type ToastLevel = 'info' | 'success' | 'error'
type Target = 'this' | 'new'

const KINDS: Array<{ id: Schedule['kind']; label: string }> = [
  { id: 'once', label: '仅一次' },
  { id: 'interval', label: '每隔' },
  { id: 'daily', label: '每天' },
  { id: 'weekly', label: '每周' }
]

/** 界面每分钟看一眼"下次运行"的倒计时 */
function useMinuteTick(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])
  return now
}

const toInput = (item: Automation): AutomationInput => ({
  id: item.id,
  name: item.name,
  prompt: item.prompt,
  sessionId: item.sessionId,
  schedule: item.schedule,
  isolation: item.isolation,
  enabled: item.enabled
})

/** 一条任务现在算出来的下次运行时间；不会再运行返回 null */
const nextOf = (item: Automation): number | null =>
  item.enabled ? nextRunAt(item.schedule, Date.now(), { createdAt: item.createdAt, lastRunAt: item.lastRunAt }) : null

function describeNext(item: Automation, now: number): string {
  if (!item.enabled) return '已关闭'
  if (item.schedule.kind === 'once' && item.runCount > 0) return '已经跑过，不会再运行'
  const next = nextOf(item)
  if (next === null) return item.schedule.kind === 'once' ? '错过了设定的时间' : '不会再运行'
  const diff = next - now
  // 主进程每 15 秒检查一次，到点后那一栏显示"即将运行"也说得通
  return diff <= 15_000 ? '即将运行' : formatNextRun(next, now)
}

export function AutomationPanel({ thread, seed, onSeedConsumed, onClose, onToast }: {
  thread: ThreadData
  /** 从 /schedule 命令带来的预填内容 */
  seed: { prompt: string; sessionId: string } | null
  onSeedConsumed: () => void
  onClose: () => void
  onToast: (message: string, level?: ToastLevel) => void
}): React.JSX.Element {
  const [items, setItems] = useState<Automation[] | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  /** 正在新建或编辑的任务；null 表示只看列表 */
  const [editing, setEditing] = useState<{ id: string | null } | null>(null)
  const now = useMinuteTick()
  const [confirm, confirmDialog] = useConfirm()

  const refresh = async (): Promise<void> => {
    try {
      setItems(await api().listAutomations())
      setFailed(null)
    } catch (err) {
      setFailed(errorMessage(err))
    }
  }

  useEffect(() => {
    void refresh()
    const unsubscribe = api().onChatEvent((event) => { if (event.type === 'automations-changed') void refresh() })
    return unsubscribe
  }, [])

  useEffect(() => {
    if (seed) setEditing({ id: null })
  }, [seed])

  const save = async (input: AutomationInput): Promise<void> => {
    try {
      setItems(await api().saveAutomation(input))
      setEditing(null)
      onSeedConsumed()
      onToast(input.id ? '定时任务已更新' : '定时任务已创建', 'success')
    } catch (err) {
      onToast(errorMessage(err), 'error')
    }
  }

  const toggle = async (item: Automation): Promise<void> => {
    try {
      setItems(await api().saveAutomation({ ...toInput(item), enabled: !item.enabled }))
    } catch (err) {
      onToast(errorMessage(err), 'error')
    }
  }

  const runNow = async (item: Automation): Promise<void> => {
    try {
      setItems(await api().runAutomationNow(item.id))
      onToast(`已启动「${item.name}」`, 'success')
    } catch (err) {
      onToast(errorMessage(err), 'error')
    }
  }

  const remove = async (item: Automation): Promise<void> => {
    const ok = await confirm({ title: `删除定时任务「${item.name}」？`, body: '它跑过的任务记录会保留。', okLabel: '删除', danger: true })
    if (!ok) return
    try {
      setItems(await api().removeAutomation(item.id))
    } catch (err) {
      onToast(errorMessage(err), 'error')
    }
  }

  const editingItem = editing?.id ? items?.find((item) => item.id === editing.id) ?? null : null

  return (
    <PanelShell
      title="定时任务"
      onClose={onClose}
      className="automation-shell"
      right={!editing ? (
        <button type="button" className="btn btn-primary" data-testid="automation-new" onClick={() => setEditing({ id: null })}>
          <CalendarClock size={13} />新建
        </button>
      ) : undefined}
    >
      {confirmDialog}
      {editing ? (
        <AutomationForm
          key={editing.id ?? 'new'}
          existing={editingItem}
          thread={thread}
          presetPrompt={seed?.prompt ?? ''}
          onCancel={() => { setEditing(null); onSeedConsumed() }}
          onSave={save}
        />
      ) : (
        <>
          <p className="panel-lead">应用开着的时候才会到点触发。关着的时候错过的，下次打开会补跑一次（24 小时内）。</p>
          {failed && <div className="panel-error"><CircleAlert size={14} />{failed}</div>}
          {items === null && !failed && <div className="panel-empty">正在读取…</div>}
          {items && items.length === 0 && (
            <div className="panel-empty" data-testid="automation-empty">
              还没有定时任务。比如每天早上让它看看有没有失败的测试、每周五生成一份周报。
            </div>
          )}
          {items?.map((item) => {
            const scheduleText = describeSchedule(item.schedule)
            return (
              <div key={item.id} className="automation" data-testid="automation-item" data-enabled={item.enabled}>
                <div className="automation-head">
                  <Switch checked={item.enabled} label={`启用「${item.name}」`} onChange={() => { void toggle(item) }} />
                  <span className="automation-name" title={item.prompt}>{item.name}</span>
                  <button type="button" className="icon-btn icon-btn-xs" title="立即运行一次" aria-label="立即运行" data-testid="automation-run"
                    onClick={() => { void runNow(item) }}><Play size={13} /></button>
                  <button type="button" className="icon-btn icon-btn-xs" title="编辑" aria-label="编辑" data-testid="automation-edit"
                    onClick={() => setEditing({ id: item.id })}><Pencil size={13} /></button>
                  <button type="button" className="icon-btn icon-btn-xs icon-btn-danger" title="删除" aria-label="删除" data-testid="automation-remove"
                    onClick={() => { void remove(item) }}><Trash2 size={13} /></button>
                </div>
                <div className="automation-line"><span className="automation-key">{scheduleText}</span><span>下次：{describeNext(item, now)}</span></div>
                <div className="automation-line automation-muted">
                  <span>{item.sessionId ? '唤醒已有任务' : '每次新开任务'}{item.isolation === 'worktree' ? '（工作树）' : ''}</span>
                  <span>{item.runCount > 0 && item.lastRunAt ? `上次 ${formatAgo(item.lastRunAt, now)}` : '还没运行过'}{item.runCount > 0 ? ` · 共 ${item.runCount} 次` : ''}</span>
                </div>
                {item.lastResult && <div className="automation-result" data-testid="automation-result">{item.lastResult}</div>}
                <details className="automation-prompt">
                  <summary>任务内容</summary>
                  <pre>{item.prompt}</pre>
                </details>
              </div>
            )
          })}
        </>
      )}
    </PanelShell>
  )
}

function AutomationForm({ existing, thread, presetPrompt, onSave, onCancel }: {
  existing: Automation | null
  thread: ThreadData
  /** 从 /schedule 命令带来的任务内容 */
  presetPrompt: string
  onSave: (input: AutomationInput) => Promise<void>
  onCancel: () => void
}): React.JSX.Element {
  const [name, setName] = useState(existing?.name ?? '')
  const [prompt, setPrompt] = useState(existing?.prompt ?? presetPrompt)
  const [form, setForm] = useState<ScheduleForm>(() => (existing ? formFromSchedule(existing.schedule) : emptyForm()))
  const [target, setTarget] = useState<Target>(existing?.sessionId ? 'this' : 'new')
  const [isolation, setIsolation] = useState<IsolationMode>(existing?.isolation ?? 'local')
  const [enabled, setEnabled] = useState(existing?.enabled ?? true)
  const [error, setError] = useState<string | null>(null)

  const result = useMemo(() => scheduleFromForm(form), [form])
  const next = 'schedule' in result
    ? nextRunAt(result.schedule, Date.now(), existing ? { createdAt: existing.createdAt, lastRunAt: existing.lastRunAt } : { createdAt: 0 })
    : null

  const submit = (): void => {
    if (!prompt.trim()) { setError('请填写到点要执行的任务'); return }
    if (!('schedule' in result)) { setError(result.error); return }
    setError(null)
    void onSave({
      id: existing?.id,
      name: name.trim(),
      prompt: prompt.trim(),
      sessionId: target === 'this' ? thread.id : '',
      schedule: result.schedule,
      isolation: target === 'new' ? isolation : undefined,
      enabled
    })
  }

  const set = (patch: Partial<ScheduleForm>): void => setForm((prev) => ({ ...prev, ...patch }))
  const field = (child: React.ReactNode): React.JSX.Element => <div className="automation-field">{child}</div>

  return (
    <div className="automation-form" data-testid="automation-form">
      {existing ? <h3 className="automation-form-title">编辑定时任务</h3> : <h3 className="automation-form-title">新建定时任务</h3>}
      <label className="field">
        <span className="field-label">名称<span className="field-optional">（不填就用任务内容）</span></span>
        <input data-testid="automation-name" value={name} placeholder="比如：每日巡检" onChange={(event) => setName(event.target.value)} />
      </label>
      <label className="field">
        <span className="field-label">到点要执行的任务</span>
        <textarea data-testid="automation-prompt" rows={3} value={prompt} placeholder="比如：运行项目测试，有失败的用例就修掉" onChange={(event) => setPrompt(event.target.value)} />
      </label>

      <div className="field">
        <span className="field-label">什么时候</span>
        <div className="segmented" role="radiogroup" aria-label="重复方式">
          {KINDS.map((kind) => (
            <button key={kind.id} type="button" role="radio" aria-checked={form.kind === kind.id}
              className={`segment ${form.kind === kind.id ? 'segment-on' : ''}`} data-testid={`automation-kind-${kind.id}`}
              onClick={() => set({ kind: kind.id })}>
              {kind.label}
            </button>
          ))}
        </div>
        {form.kind === 'once' && field(
          <input type="datetime-local" data-testid="automation-once" value={form.once} aria-label="日期和时间" onChange={(event) => set({ once: event.target.value })} />
        )}
        {form.kind === 'interval' && field(
          <span className="field-inline">
            <input type="number" min={1} data-testid="automation-minutes" value={form.minutes} aria-label="间隔分钟数" onChange={(event) => set({ minutes: event.target.value })} />
            <span className="automation-unit">分钟一次</span>
          </span>
        )}
        {form.kind === 'daily' && field(
          <input type="time" data-testid="automation-time" value={form.time} aria-label="几点" onChange={(event) => set({ time: event.target.value })} />
        )}
        {form.kind === 'weekly' && field(
          <span className="field-inline">
            <select data-testid="automation-weekday" value={form.weekday} aria-label="星期" onChange={(event) => set({ weekday: event.target.value })}>
              {WEEKDAYS.map((label, i) => <option key={label} value={i}>{label}</option>)}
            </select>
            <input type="time" data-testid="automation-time" value={form.time} aria-label="几点" onChange={(event) => set({ time: event.target.value })} />
          </span>
        )}
        <p className="field-hint" data-testid="automation-preview">
          {'schedule' in result
            ? `${describeSchedule(result.schedule)}${next !== null ? ` · 下一次：${next <= Date.now() ? '马上' : formatNextRun(next)}` : ''}`
            : result.error}
        </p>
      </div>

      <div className="field">
        <span className="field-label">运行在哪个任务里</span>
        <div className="automation-targets" role="radiogroup" aria-label="运行在哪个任务里">
          <button type="button" role="radio" aria-checked={target === 'this'} className={`automation-target ${target === 'this' ? 'automation-target-on' : ''}`}
            data-testid="automation-target-this" onClick={() => setTarget('this')}>
            <b>唤醒当前任务</b>
            <span>{thread.draft ? '这个任务还没发过消息，到点时直接开始' : `「${thread.title}」`}。带着之前的上下文接着干。</span>
          </button>
          <button type="button" role="radio" aria-checked={target === 'new'} className={`automation-target ${target === 'new' ? 'automation-target-on' : ''}`}
            data-testid="automation-target-new" onClick={() => setTarget('new')}>
            <b>每次新开任务</b>
            <span>每次都是干净的上下文，记录在任务列表里单独一条。</span>
          </button>
        </div>
        {target === 'new' && (
          <div className="segmented automation-isolation" role="radiogroup" aria-label="新任务的工作环境">
            {(['local', 'worktree'] as const).map((mode) => (
              <button key={mode} type="button" role="radio" aria-checked={isolation === mode}
                className={`segment ${isolation === mode ? 'segment-on' : ''}`} data-testid={`automation-isolation-${mode}`} onClick={() => setIsolation(mode)}>
                {mode === 'local' ? '本地' : '工作树'}
              </button>
            ))}
          </div>
        )}
      </div>

      <label className="field field-row">
        <span className="field-label">创建后立即启用</span>
        <Switch checked={enabled} label="创建后立即启用" onChange={setEnabled} />
      </label>

      {error && <div className="panel-error" data-testid="automation-error">{error}</div>}
      <div className="automation-actions">
        <button type="button" className="btn" onClick={onCancel}>取消</button>
        <button type="button" className="btn btn-primary" data-testid="automation-save" onClick={submit}>{existing ? '保存' : '创建'}</button>
      </div>
    </div>
  )
}
