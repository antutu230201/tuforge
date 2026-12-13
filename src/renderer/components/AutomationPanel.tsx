// 定时任务面板：到点唤醒任务跑一遍。可以唤醒当前任务（接着之前的上下文），也可以每次新开一个。
import { useEffect, useMemo, useState } from 'react'
import { CalendarClock, CircleAlert, Pencil, Play, Trash2 } from 'lucide-react'
import type { Automation, AutomationInput, IsolationMode, Schedule } from '../../shared/types'
import { describeSchedule, formatNextRun, nextRunAt } from '../../agent/schedule'
import type { ThreadData } from '../logic/threads'
import { api, errorMessage } from '../api'
import {
  emptyForm, formFromSchedule, scheduleFromForm, weekdaysFor, type ScheduleForm
} from '../logic/schedule-form'
import { useI18n, type StringKey, type Translator } from '../i18n'
import { formatAgo } from '../logic/format'
import { PanelShell } from './PanelShell'
import { Switch, useConfirm } from './ui'

type ToastLevel = 'info' | 'success' | 'error'
type Target = 'this' | 'new'

const KINDS: Array<{ id: Schedule['kind']; labelKey: StringKey }> = [
  { id: 'once', labelKey: 'automation.kindOnce' },
  { id: 'interval', labelKey: 'automation.kindInterval' },
  { id: 'daily', labelKey: 'automation.kindDaily' },
  { id: 'weekly', labelKey: 'automation.kindWeekly' }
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

function describeNext(item: Automation, now: number, t: Translator, lang: 'zh' | 'en'): string {
  if (!item.enabled) return t('automation.disabled')
  if (item.schedule.kind === 'once' && item.runCount > 0) return t('automation.alreadyRan')
  const next = nextOf(item)
  if (next === null) return item.schedule.kind === 'once' ? t('automation.missed') : t('automation.wontRun')
  const diff = next - now
  // 主进程每 15 秒检查一次，到点后那一栏显示"即将运行"也说得通
  return diff <= 15_000 ? t('automation.soon') : formatNextRun(next, now, lang)
}

export function AutomationPanel({ thread, seed, onSeedConsumed, onClose, onToast }: {
  thread: ThreadData
  /** 从 /schedule 命令带来的预填内容 */
  seed: { prompt: string; sessionId: string } | null
  onSeedConsumed: () => void
  onClose: () => void
  onToast: (message: string, level?: ToastLevel) => void
}): React.JSX.Element {
  const { lang, t } = useI18n()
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
      onToast(input.id ? t('automation.updated') : t('automation.created'), 'success')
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
      onToast(t('automation.started', { name: item.name }), 'success')
    } catch (err) {
      onToast(errorMessage(err), 'error')
    }
  }

  const remove = async (item: Automation): Promise<void> => {
    const ok = await confirm({ title: t('automation.deleteTitle', { name: item.name }), body: t('automation.deleteBody'), okLabel: t('common.delete'), danger: true })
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
      title={t('common.automations')}
      onClose={onClose}
      className="automation-shell"
      right={!editing ? (
        <button type="button" className="btn btn-primary" data-testid="automation-new" onClick={() => setEditing({ id: null })}>
          <CalendarClock size={13} />{t('automation.new')}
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
          <p className="panel-lead">{t('automation.lead')}</p>
          {failed && <div className="panel-error"><CircleAlert size={14} />{failed}</div>}
          {items === null && !failed && <div className="panel-empty">{t('common.loading')}</div>}
          {items && items.length === 0 && (
            <div className="panel-empty" data-testid="automation-empty">
              {t('automation.empty')}
            </div>
          )}
          {items?.map((item) => {
            const scheduleText = describeSchedule(item.schedule, lang)
            return (
              <div key={item.id} className="automation" data-testid="automation-item" data-enabled={item.enabled}>
                <div className="automation-head">
                  <Switch checked={item.enabled} label={t('automation.enable', { name: item.name })} onChange={() => { void toggle(item) }} />
                  <span className="automation-name" title={item.prompt}>{item.name}</span>
                  <button type="button" className="icon-btn icon-btn-xs" title={t('automation.runOnceTitle')} aria-label={t('automation.runNow')} data-testid="automation-run"
                    onClick={() => { void runNow(item) }}><Play size={13} /></button>
                  <button type="button" className="icon-btn icon-btn-xs" title={t('common.edit')} aria-label={t('common.edit')} data-testid="automation-edit"
                    onClick={() => setEditing({ id: item.id })}><Pencil size={13} /></button>
                  <button type="button" className="icon-btn icon-btn-xs icon-btn-danger" title={t('common.delete')} aria-label={t('common.delete')} data-testid="automation-remove"
                    onClick={() => { void remove(item) }}><Trash2 size={13} /></button>
                </div>
                <div className="automation-line"><span className="automation-key">{scheduleText}</span><span>{t('automation.next', { when: describeNext(item, now, t, lang) })}</span></div>
                <div className="automation-line automation-muted">
                  <span>{item.sessionId ? t('automation.wakeExisting') : t('automation.newEachTime')}{item.isolation === 'worktree' ? t('automation.worktreeSuffix') : ''}</span>
                  <span>{item.runCount > 0 && item.lastRunAt ? t('automation.lastRun', { when: formatAgo(item.lastRunAt, now, lang) }) : t('automation.neverRan')}{item.runCount > 0 ? t('automation.runCount', { count: item.runCount }) : ''}</span>
                </div>
                {item.lastResult && <div className="automation-result" data-testid="automation-result">{item.lastResult}</div>}
                <details className="automation-prompt">
                  <summary>{t('automation.promptSummary')}</summary>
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
  const { lang, t } = useI18n()
  const [name, setName] = useState(existing?.name ?? '')
  const [prompt, setPrompt] = useState(existing?.prompt ?? presetPrompt)
  const [form, setForm] = useState<ScheduleForm>(() => (existing ? formFromSchedule(existing.schedule) : emptyForm()))
  const [target, setTarget] = useState<Target>(existing?.sessionId ? 'this' : 'new')
  const [isolation, setIsolation] = useState<IsolationMode>(existing?.isolation ?? 'local')
  const [enabled, setEnabled] = useState(existing?.enabled ?? true)
  const [error, setError] = useState<string | null>(null)

  const result = useMemo(() => scheduleFromForm(form, Date.now(), lang), [form, lang])
  const next = 'schedule' in result
    ? nextRunAt(result.schedule, Date.now(), existing ? { createdAt: existing.createdAt, lastRunAt: existing.lastRunAt } : { createdAt: 0 })
    : null

  const submit = (): void => {
    if (!prompt.trim()) { setError(t('automation.promptRequired')); return }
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
      {existing ? <h3 className="automation-form-title">{t('automation.editTitle')}</h3> : <h3 className="automation-form-title">{t('automation.newTitle')}</h3>}
      <label className="field">
        <span className="field-label">{t('automation.nameLabel')}<span className="field-optional">{t('automation.nameOptional')}</span></span>
        <input data-testid="automation-name" value={name} placeholder={t('automation.namePlaceholder')}  onChange={(event) => setName(event.target.value)} />
      </label>
      <label className="field">
        <span className="field-label">{t('automation.promptLabel')}</span>
        <textarea data-testid="automation-prompt" rows={3} value={prompt} placeholder={t('automation.promptPlaceholder')}  onChange={(event) => setPrompt(event.target.value)} />
      </label>

      <div className="field">
        <span className="field-label">{t('automation.whenLabel')}</span>
        <div className="segmented" role="radiogroup" aria-label={t('automation.repeatLabel')}>
          {KINDS.map((kind) => (
            <button key={kind.id} type="button" role="radio" aria-checked={form.kind === kind.id}
              className={`segment ${form.kind === kind.id ? 'segment-on' : ''}`} data-testid={`automation-kind-${kind.id}`}
              onClick={() => set({ kind: kind.id })}>
              {t(kind.labelKey)}
            </button>
          ))}
        </div>
        {form.kind === 'once' && field(
          <input type="datetime-local" data-testid="automation-once" value={form.once} aria-label={t('automation.dateTimeLabel')} onChange={(event) => set({ once: event.target.value })} />
        )}
        {form.kind === 'interval' && field(
          <span className="field-inline">
            <input type="number" min={1} data-testid="automation-minutes" value={form.minutes} aria-label={t('automation.minutesLabel')} onChange={(event) => set({ minutes: event.target.value })} />
            <span className="automation-unit">{t('automation.minutesUnit')}</span>
          </span>
        )}
        {form.kind === 'daily' && field(
          <input type="time" data-testid="automation-time" value={form.time} aria-label={t('automation.timeLabel')} onChange={(event) => set({ time: event.target.value })} />
        )}
        {form.kind === 'weekly' && field(
          <span className="field-inline">
            <select data-testid="automation-weekday" value={form.weekday} aria-label={t('automation.weekdayLabel')}  onChange={(event) => set({ weekday: event.target.value })}>
              {weekdaysFor(lang).map((label, i) => <option key={label} value={i}>{label}</option>)}
            </select>
            <input type="time" data-testid="automation-time" value={form.time} aria-label={t('automation.timeLabel')} onChange={(event) => set({ time: event.target.value })} />
          </span>
        )}
        <p className="field-hint" data-testid="automation-preview">
          {'schedule' in result
            ? next !== null
              ? t('automation.previewNext', { schedule: describeSchedule(result.schedule, lang), when: next <= Date.now() ? t('automation.immediately') : formatNextRun(next, Date.now(), lang) })
              : describeSchedule(result.schedule, lang)
            : result.error}
        </p>
      </div>

      <div className="field">
        <span className="field-label">{t('automation.targetLabel')}</span>
        <div className="automation-targets" role="radiogroup" aria-label={t('automation.targetLabel')}>
          <button type="button" role="radio" aria-checked={target === 'this'} className={`automation-target ${target === 'this' ? 'automation-target-on' : ''}`}
            data-testid="automation-target-this" onClick={() => setTarget('this')}>
            <b>{t('automation.wakeCurrent')}</b>
            <span>{thread.draft ? t('automation.wakeCurrentDraft') : t('automation.wakeCurrentNamed', { title: thread.title })}</span>
          </button>
          <button type="button" role="radio" aria-checked={target === 'new'} className={`automation-target ${target === 'new' ? 'automation-target-on' : ''}`}
            data-testid="automation-target-new" onClick={() => setTarget('new')}>
            <b>{t('automation.newEachTime')}</b>
            <span>{t('automation.newEachHint')}</span>
          </button>
        </div>
        {target === 'new' && (
          <div className="segmented automation-isolation" role="radiogroup" aria-label={t('automation.newEnvLabel')}>
            {(['local', 'worktree'] as const).map((mode) => (
              <button key={mode} type="button" role="radio" aria-checked={isolation === mode}
                className={`segment ${isolation === mode ? 'segment-on' : ''}`} data-testid={`automation-isolation-${mode}`} onClick={() => setIsolation(mode)}>
                {mode === 'local' ? t('common.local') : t('common.worktree')}
              </button>
            ))}
          </div>
        )}
      </div>

      <label className="field field-row">
        <span className="field-label">{t('automation.enableOnCreate')}</span>
        <Switch checked={enabled} label={t('automation.enableOnCreate')} onChange={setEnabled} />
      </label>

      {error && <div className="panel-error" data-testid="automation-error">{error}</div>}
      <div className="automation-actions">
        <button type="button" className="btn" onClick={onCancel}>{t('common.cancel')}</button>
        <button type="button" className="btn btn-primary" data-testid="automation-save" onClick={submit}>{existing ? t('common.save') : t('common.create')}</button>
      </div>
    </div>
  )
}
