// 应用的装配：启动流程、事件订阅、线程动作、快捷键调度、面板和对话框的开关。
import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import { MoonStar } from 'lucide-react'
import type { ChatEvent, LegacyThread, Settings, WorkspaceInfo } from '../shared/types'
import { PLAN_PREFIX, stripPlanPrefix } from '../shared/title'
import type { DiscountWindowInfo } from '../../packages/cost-mcp/src/core'
import { parseCommand, type CommandAction } from './logic/commands'
import { I18nProvider, makeT } from './i18n'
import { api, errorMessage } from './api'
import {
  followUpsOf, initialThreadsState, isActiveThread, lastTurnStart, needsHistory, nextAttention, orderedThreads, threadsReducer
} from './logic/threads'
import { basename, isWorkspaceRoot } from './logic/format'
import { shortcutsFor, matchShortcutWith, type ShortcutAction } from './logic/shortcuts'
import { loadPinned, rememberWorkspace, savePinned, usePrefs } from './prefs'
import { ChatView, ApprovalCard, EmptyState } from './components/ChatView'
import { Composer } from './components/Composer'
import { ParallelCompare } from './components/ParallelCompare'
import { Sidebar } from './components/Sidebar'
import { TopBar } from './components/TopBar'
import { PanelHost } from './components/PanelHost'
import type { Panel } from './components/panel'
import type { BrowserRequest } from './components/BrowserPanel'
import { Dialogs } from './components/Dialogs'
import type { AppCommand } from './components/CommandMenu'
import { ToastViewport, consumeEscape, useConfirm, useDragWidth, useToasts } from './components/ui'

export type DialogKind = 'settings' | 'shortcuts' | 'command' | 'onboarding' | null

/** 流式事件攒这么多毫秒再一起交给界面 */
const FLUSH_MS = 16

const uid = (): string => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
const localDay = (d = new Date()): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const isEditable = (target: EventTarget | null): target is HTMLTextAreaElement | HTMLInputElement | HTMLSelectElement =>
  target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement || target instanceof HTMLSelectElement

/** 现在是不是折扣时段。账本里给当前模型配了折扣就按它算；没配的话按老规矩 22:00–08:00 */
function inDiscount(discount: DiscountWindowInfo | null, now = new Date()): boolean {
  if (discount) return discount.active
  const hour = now.getHours()
  return hour >= 22 || hour < 8
}

/** 把老版本存在浏览器里的会话搬进应用数据目录 */
async function importLegacyThreads(onDone: (count: number) => void): Promise<void> {
  try {
    const raw = localStorage.getItem('tuforge-sessions')
    if (!raw) return
    const list = JSON.parse(raw) as Array<Partial<LegacyThread>>
    if (!Array.isArray(list)) return
    const count = await api().importLegacyThreads(
      list
        .filter((thread) => thread && typeof thread.id === 'string')
        .map((thread) => ({
          id: thread.id!,
          title: typeof thread.title === 'string' ? thread.title : '',
          items: Array.isArray(thread.items) ? thread.items.filter((item) => item && typeof item.text === 'string') : []
        }))
    )
    // 搬完了才清掉旧数据；中途出错的话旧数据原样留着，下次再试
    localStorage.removeItem('tuforge-sessions')
    if (count > 0) onDone(count)
  } catch { /* 老数据读不出来就算了，不影响使用 */ }
}

export default function App(): React.JSX.Element {
  const [prefs, updatePrefs] = usePrefs()
  const tr = makeT(prefs.language)
  // 回调里要用最新语言，但回调本身只注册一次
  const trRef = useRef(tr)
  trRef.current = tr
  const prefsRef = useRef(prefs)
  prefsRef.current = prefs
  const [settings, setSettings] = useState<Settings | null>(null)
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const [threads, dispatch] = useReducer(threadsReducer, initialThreadsState)
  const stateRef = useRef(threads)
  stateRef.current = threads
  const [panel, setPanel] = useState<Panel | null>(null)
  const [dialog, setDialog] = useState<DialogKind>(null)
  /** 每个线程自己的输入草稿：切换线程时不至于把给 A 的话发给 B */
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [search, setSearch] = useState('')
  const [workspaceInfo, setWorkspaceInfo] = useState<WorkspaceInfo | null>(null)
  const [discount, setDiscount] = useState<DiscountWindowInfo | null>(null)
  const [costToday, setCostToday] = useState<number | null>(null)
  const [costLoaded, setCostLoaded] = useState(false)
  const [automationCount, setAutomationCount] = useState(0)
  /** 夜间排队的那条消息 */
  const [nightQueued, setNightQueued] = useState<{ sessionId: string; text: string } | null>(null)
  const [automationSeed, setAutomationSeed] = useState<{ prompt: string; sessionId: string } | null>(null)
  const [browserRequest, setBrowserRequest] = useState<BrowserRequest | null>(null)
  const { toasts, show: toast, dismiss } = useToasts()
  const toastRef = useRef(toast)
  toastRef.current = toast
  const discountRef = useRef(discount)
  discountRef.current = discount
  const [confirm, confirmDialog] = useConfirm()
  const active = threads.threads[threads.activeId]
  const list = orderedThreads(threads)

  const saveSettings = useCallback(async (patch: Partial<Settings>): Promise<Settings> => {
    const next = await api().saveSettings(patch)
    setSettings(next)
    if (patch.workspace) {
      // 换项目时把原来那个也记进"最近打开"（第一次用的目录来自配置，没走过这里），不然切走了就切不回来
      const previous = settingsRef.current?.workspace
      if (previous && previous !== patch.workspace) rememberWorkspace(previous)
      rememberWorkspace(patch.workspace)
      // 整块磁盘当工作区：提前说清楚，别等 Agent 去扫全盘了才发现
      if (isWorkspaceRoot(patch.workspace)) {
        toastRef.current(trRef.current('app.workspaceRootWarning'), 'error')
      }
    }
    return next
  }, [])

  const refreshCost = useCallback(async (): Promise<void> => {
    try {
      const summary = await api().costSummary(7)
      setDiscount(summary.discount)
      setCostToday(summary.days.find((day) => day.day === localDay())?.costs.CNY ?? null)
      setCostLoaded(true)
    } catch { /* 账本读不出来时不打断使用 */ }
  }, [])

  const refreshAutomations = useCallback(async (): Promise<void> => {
    try {
      setAutomationCount((await api().listAutomations()).filter((item) => item.enabled).length)
    } catch { /* 忽略 */ }
  }, [])

  // ───────────── 历史加载 ─────────────
  const loading = useRef(new Map<string, Promise<void>>())
  /** 把一个线程的历史从主进程拿回来。已经在拿了就等那一次，不重复请求 */
  const ensureLoaded = useCallback((sessionId: string): Promise<void> => {
    const thread = stateRef.current.threads[sessionId]
    if (!needsHistory(thread)) return Promise.resolve()
    const inflight = loading.current.get(sessionId)
    if (inflight) return inflight
    const task = (async () => {
      try {
        const messages = await api().threadMessages(sessionId)
        dispatch({ type: 'history', sessionId, messages })
      } catch (err) {
        // 读不到就当空的处理，不然这个线程会一直卡着不显示新内容
        toastRef.current(trRef.current('app.historyFailed', { title: thread?.title ?? trRef.current('common.task'), error: errorMessage(err) }), 'error')
        dispatch({ type: 'history', sessionId, messages: [] })
      } finally {
        loading.current.delete(sessionId)
      }
    })()
    loading.current.set(sessionId, task)
    return task
  }, [])

  /** 正在看的线程，或者后台有新动静的线程，需要把历史拿回来 */
  const scheduleLoads = useCallback((): void => {
    const state = stateRef.current
    for (const thread of Object.values(state.threads)) {
      if (needsHistory(thread) && (thread.id === state.activeId || thread.pending.length > 0)) void ensureLoaded(thread.id)
    }
  }, [ensureLoaded])

  // ───────────── 启动 ─────────────
  const [bootError, setBootError] = useState<string | null>(null)
  const boot = useCallback(async (): Promise<void> => {
    setBootError(null)
    let config: Settings
    try {
      await importLegacyThreads((count) => toastRef.current(trRef.current('app.legacyImported', { count })))
      const [threadList, loaded] = await Promise.all([api().listThreads(), api().getSettings()])
      config = loaded
      dispatch({ type: 'boot', threads: threadList, pinned: loadPinned(), activeId: localStorage.getItem('tuforge-active') ?? '' })
      setSettings(config)
    } catch (err) {
      // 这时主界面还没出来，提示条看不见：把原因记下来，启动屏上直接显示
      setBootError(errorMessage(err))
      return
    }
    scheduleLoads()
    void refreshCost()
    void refreshAutomations()
    // 第一次用、也没填 Key：带着走一遍
    if (!prefsRef.current.onboarded && !config.apiKey && config.preset !== 'mock') setDialog('onboarding')
  }, [scheduleLoads, refreshAutomations, refreshCost])

  useEffect(() => { void boot() }, [boot])

  // 一个任务都没有的时候开一个空白的
  useEffect(() => {
    if (threads.booted && !threads.activeId) dispatch({ type: 'create', id: crypto.randomUUID() })
  }, [threads.booted, threads.activeId])

  useEffect(() => {
    if (threads.activeId) {
      localStorage.setItem('tuforge-active', threads.activeId)
      scheduleLoads()
    }
  }, [threads.activeId, scheduleLoads])

  useEffect(() => {
    // 面板（比如文件树）请求往当前输入框里插一段文字
    const insert = (event: Event): void => {
      const text = (event as CustomEvent<string>).detail
      const sessionId = stateRef.current.activeId
      if (!sessionId || !text) return
      setDrafts((prev) => ({ ...prev, [sessionId]: `${prev[sessionId] ?? ''}${prev[sessionId] ? ' ' : ''}${text}` }))
      window.dispatchEvent(new Event('tuforge:focus-input'))
    }
    window.addEventListener('tuforge:insert-text', insert)
    return () => window.removeEventListener('tuforge:insert-text', insert)
  }, [])

  const pinnedKey = list.filter((thread) => thread.pinned).map((thread) => thread.id).join(',')
  useEffect(() => { savePinned(pinnedKey ? pinnedKey.split(',') : []) }, [pinnedKey])

  // ───────────── 事件订阅 ─────────────
  // 订阅只做一次；处理逻辑每次都从 ref 里拿最新的，免得闭包过期
  const onEvents = useRef<(events: ChatEvent[]) => void>(() => {})
  onEvents.current = (events) => {
    for (const event of events) {
      if (event.type === 'toast') toastRef.current(event.message, event.level ?? 'info')
      else if (event.type === 'automations-changed') void refreshAutomations()
      // Agent 打开了预览：把浏览器面板叫出来并跳过去
      else if (event.type === 'preview') {
        setPanel((current) => current ?? 'browser')
        setBrowserRequest((current) => ({ url: event.url, n: (current?.n ?? 0) + 1 }))
      }
    }
    if (events.some((event) => event.type === 'usage')) void refreshCost()
    dispatch({ type: 'events', events })
    scheduleLoads()
  }
  useEffect(() => {
    let buffer: ChatEvent[] = []
    let timer: number | null = null
    const flush = (): void => {
      timer = null
      if (!buffer.length) return
      const batch = buffer
      buffer = []
      onEvents.current(batch)
    }
    const unsubscribe = api().onChatEvent((event) => {
      const last = buffer[buffer.length - 1]
      // 同一条消息的流式输出合成一条，免得每吐一个字就重渲染一次
      if (event.type === 'token' && last?.type === 'token' && last.sessionId === event.sessionId && last.channel === event.channel) {
        buffer[buffer.length - 1] = { ...last, text: last.text + event.text }
        timer ??= window.setTimeout(flush, FLUSH_MS)
        return
      }
      buffer.push(event)
      timer ??= window.setTimeout(flush, FLUSH_MS)
    })
    return () => {
      unsubscribe()
      if (timer !== null) clearTimeout(timer)
    }
  }, [])

  // ───────────── 发送 ─────────────
  const sending = useRef(new Set<string>())
  /** 真正把一条消息交给主进程。fallbackText：没发出去时放回输入框的原话 */
  const sendMessage = useCallback(async (sessionId: string, text: string, image?: string, fallbackText = text, extra?: { model?: string; parallelGroupId?: string; isolation?: 'local' | 'worktree' }): Promise<boolean> => {
    const thread = stateRef.current.threads[sessionId]
    if (!thread || (!text.trim() && !image) || sending.current.has(sessionId)) return false
    sending.current.add(sessionId)
    try {
      // 先把历史拿回来，不然刚发出去的消息会被随后到达的旧记录盖掉
      await ensureLoaded(sessionId)
      dispatch({ type: 'sent', sessionId, text, image })
      try {
        await api().sendChat(sessionId, text, image, {
          isolation: extra?.isolation ?? (thread.draft ? prefsRef.current.isolation : undefined),
          title: thread.customTitle ? thread.title : undefined,
          model: extra?.model,
          parallelGroupId: extra?.parallelGroupId
        })
        return true
      } catch (err) {
        dispatch({ type: 'send-failed', sessionId, text, error: errorMessage(err) })
        setDrafts((prev) => ({ ...prev, [sessionId]: [fallbackText, prev[sessionId]].filter(Boolean).join('\n') }))
        toastRef.current(errorMessage(err), 'error')
        return false
      }
    } finally {
      sending.current.delete(sessionId)
    }
  }, [ensureLoaded])

  const runCommand = useCallback(async (action: CommandAction, args: string): Promise<void> => {
    const state = stateRef.current
    switch (action) {
      case 'clear':
        await actionsRef.current.removeThread(state.activeId)
        return
      case 'new':
        actionsRef.current.newThread()
        return
      case 'schedule':
        setAutomationSeed({ prompt: args, sessionId: state.activeId })
        setPanel('automations')
        return
      case 'cost':
        setPanel('cost')
        return
      case 'shortcuts':
        setDialog('shortcuts')
        return
      case 'settings':
        setDialog('settings')
        return
      case 'help':
        setDialog('command')
    }
  }, [])

  const onComposerSend = useCallback(async (image?: string): Promise<void> => {
    const state = stateRef.current
    const sessionId = state.activeId
    const thread = state.threads[sessionId]
    const raw = (drafts[sessionId] ?? '').trim()
    if (!thread || (!raw && !image)) return
    const prefsNow = prefsRef.current
    const setDraft = (text: string): void => setDrafts((prev) => ({ ...prev, [sessionId]: text }))
    const deliver = async (message: string): Promise<void> => {
      const outgoing = prefsNow.planMode && !message.startsWith(PLAN_PREFIX) ? `${PLAN_PREFIX}${message}` : message
      if (isActiveThread(thread)) {
        if (image) toastRef.current(trRef.current('app.queuedNoImage'), 'info')
        dispatch({ type: 'queue', followUp: { id: uid(), sessionId, text: outgoing } })
        setDraft('')
        return
      }
      if (prefsNow.nightQueue && !inDiscount(discountRef.current)) {
        setNightQueued({ sessionId, text: outgoing })
        setDraft('')
        toastRef.current(trRef.current('app.nightQueued'))
        return
      }
      setDraft('')
      if (await sendMessage(sessionId, outgoing, image, raw)) {
        // 发出去了就把焦点放回输入框，接着打下一句
        window.dispatchEvent(new Event('tuforge:focus-input'))
      }
    }
    const parsed = raw ? parseCommand(raw, prefsRef.current.language) : null
    if (parsed) {
      const { command, args } = parsed
      if (command.action) { setDraft(''); await runCommand(command.action, args); return }
      if (command.fill) { await deliver(command.fill + args); return }
    }
    await deliver(raw)
  }, [drafts, runCommand, sendMessage])

  // 这一轮结束了，排队的追问自动发出去（每个线程各发各的）
  useEffect(() => {
    for (const [sessionId, thread] of Object.entries(threads.threads)) {
      if (isActiveThread(thread) || sending.current.has(sessionId)) continue
      const next = threads.followUps.find((followUp) => followUp.sessionId === sessionId)
      if (!next) continue
      dispatch({ type: 'unqueue', id: next.id })
      void sendMessage(sessionId, next.text)
    }
  }, [threads, sendMessage])

  // 夜间排队：到了折扣时段自动发
  useEffect(() => {
    if (!nightQueued) return
    const check = (): void => {
      if (nightQueued && inDiscount(discountRef.current)) {
        const queued = nightQueued
        setNightQueued(null)
        void sendMessage(queued.sessionId, queued.text)
      }
    }
    check()
    const timer = setInterval(check, 30_000)
    return () => clearInterval(timer)
  }, [nightQueued, sendMessage])

  // ───────────── 线程动作 ─────────────
  const actions = {
    newThread: (): void => {
      dispatch({ type: 'create', id: crypto.randomUUID() })
      window.dispatchEvent(new Event('tuforge:focus-input'))
    },
    stop: async (sessionId = stateRef.current.activeId): Promise<void> => {
      try { await api().stopChat(sessionId) } catch (err) { toastRef.current(errorMessage(err), 'error') }
    },
    retry: async (): Promise<void> => {
      const sessionId = stateRef.current.activeId
      try {
        await ensureLoaded(sessionId)
        const items = stateRef.current.threads[sessionId]?.items ?? []
        const at = lastTurnStart(items)
        // 最后一轮的回答先从界面上撤掉，重新生成的内容接在用户的话后面
        dispatch({ type: 'truncate-turn', sessionId })
        try {
          await api().retryChat(sessionId)
        } catch (err) {
          if (at >= 0) dispatch({ type: 'restore-turn', sessionId, items: items.slice(at + 1) })
          throw err
        }
      } catch (err) {
        toastRef.current(errorMessage(err), 'error')
      }
    },
    respond: async (ok: boolean): Promise<void> => {
      const state = stateRef.current
      const approval = state.approvals[state.activeId]
      if (!approval) return
      dispatch({ type: 'resolve-approval', sessionId: state.activeId })
      try { await api().respondApproval(state.activeId, approval.id, ok) } catch (err) { toastRef.current(errorMessage(err), 'error') }
    },
    removeThread: async (sessionId: string): Promise<void> => {
      const thread = stateRef.current.threads[sessionId]
      if (!thread) return
      const ok = await confirm({
        title: tr('app.deleteTaskTitle'),
        body: thread.isolation === 'worktree' ? tr('app.deleteTaskWorktreeBody') : tr('app.deleteTaskBody'),
        okLabel: tr('common.delete'),
        danger: true
      })
      if (!ok) return
      try {
        await api().resetChat(sessionId)
        dispatch({ type: 'remove', sessionId })
      } catch (err) {
        toastRef.current(errorMessage(err), 'error')
      }
    },
    renameThread: async (sessionId: string, title: string): Promise<void> => {
      const thread = stateRef.current.threads[sessionId]
      const name = title.trim()
      if (!thread || !name || name === thread.title) return
      dispatch({ type: 'rename', sessionId, title: name })
      // 还没发过消息的线程主进程里没有记录，名字等第一次发送时再带过去
      if (thread.draft) return
      try {
        await api().renameThread(sessionId, name)
      } catch (err) {
        dispatch({ type: 'rename', sessionId, title: thread.title })
        toastRef.current(errorMessage(err), 'error')
      }
    },
    togglePin: (sessionId: string): void => dispatch({ type: 'toggle-pin', sessionId }),
    forkThread: async (sessionId: string): Promise<void> => {
      try {
        const thread = await api().forkThread(sessionId)
        dispatch({ type: 'insert', thread })
        toastRef.current(tr('sidebar.forked'), 'success')
      } catch (err) {
        toastRef.current(errorMessage(err), 'error')
      }
    },
    unqueue: (id: string): void => dispatch({ type: 'unqueue', id }),
    sendNightQueued: (): void => {
      if (!nightQueued) return
      const queued = nightQueued
      setNightQueued(null)
      void sendMessage(queued.sessionId, queued.text)
    },
    cancelNightQueued: (): void => {
      if (!nightQueued) return
      setDrafts((prev) => ({ ...prev, [nightQueued.sessionId]: nightQueued.text.replace(PLAN_PREFIX, '') }))
      setNightQueued(null)
    },
    exportThread: (): void => {
      const thread = stateRef.current.threads[stateRef.current.activeId]
      if (!thread) return
      const lines = thread.items.map((item) => {
        switch (item.kind) {
          case 'user': return tr('app.exportMe', { text: stripPlanPrefix(item.text) })
          case 'assistant': return `## TuForge\n\n${item.text}`
          case 'tool': return tr('app.exportTool', { name: item.name, output: item.output ?? '' }).slice(0, 600)
          case 'error': return tr('app.exportError', { text: item.text })
          default: return ''
        }
      }).filter(Boolean)
      // 走主进程的保存对话框：blob 下载的中文文件名在 Linux 下会丢，存下来叫 "download"
      const filename = `tuforge-${thread.title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 40) || tr('app.exportFallbackName')}.md`
      void api().exportFile(filename, `# ${thread.title}\n\n${lines.join('\n\n')}\n`).then(
        (path) => { if (path) toastRef.current(tr('app.exportedTo', { path }), 'success') },
        (err: unknown) => toastRef.current(tr('app.exportFailed', { error: errorMessage(err) }), 'error')
      )
    },
    restoreCheckpoint: async (): Promise<void> => {
      const state = stateRef.current
      const ok = await confirm({
        title: tr('app.rollbackTitle'),
        body: tr('app.rollbackBody'),
        okLabel: tr('app.rollback'),
        danger: true
      })
      if (!ok) return
      try { toastRef.current(await api().restoreCheckpoint(state.activeId)) } catch (err) { toastRef.current(errorMessage(err), 'error') }
    },
    pickWorkspace: async (): Promise<void> => {
      try {
        const dir = await api().pickWorkspace()
        if (dir) {
          await saveSettings({ workspace: dir })
          toastRef.current(tr('app.switchedTo', { name: basename(dir) }), 'success')
        }
      } catch (err) { toastRef.current(errorMessage(err), 'error') }
    },
    switchWorkspace: (dir: string): void => { void saveSettings({ workspace: dir }).catch((err: unknown) => toastRef.current(errorMessage(err), 'error')) },
    jumpToAttention: (): void => {
      const target = nextAttention(stateRef.current)
      if (target) dispatch({ type: 'select', sessionId: target.id })
    },
    parallelDispatch: (models: string[]): void => {
      const state = stateRef.current
      const text = (drafts[state.activeId] ?? '').trim()
      if (!text || models.length < 2) return
      const groupId = uid()
      const ids = models.map(() => crypto.randomUUID())
      ids.forEach((id, i) => dispatch({ type: 'create', id, model: models[i], parallelGroupId: groupId, select: i === 0 }))
      setDrafts((prev) => ({ ...prev, [state.activeId]: '' }))
      toastRef.current(tr('parallel.dispatched', { count: models.length }), 'success')
      // 每个模型一个新线程、独立工作树，并行跑
      // 等新线程进状态再发，不然 sendMessage 找不到线程
      setTimeout(() => {
        ids.forEach((id, i) => {
          void sendMessage(id, text, undefined, text, { model: models[i], parallelGroupId: groupId, isolation: 'worktree' })
        })
      }, 60)
    },
    mergeParallel: async (sessionId: string): Promise<void> => {
      try {
        // 一键合并：先把这个方案工作树里的改动全部暂存并提交，再合并回主分支
        const thread = stateRef.current.threads[sessionId]
        await api().reviewAll(sessionId, 'stage')
        await api().reviewCommit(sessionId, `并行方案${thread?.model ? `（${thread.model}）` : ''}：${thread?.title ?? ''}`.slice(0, 72)).catch(() => null)
        const result = await api().reviewMerge(sessionId)
        toastRef.current(tr('parallel.merged', { target: result.target }), 'success')
      } catch (err) {
        toastRef.current(tr('parallel.mergeFailed', { error: errorMessage(err) }), 'error')
      }
    },
    togglePanel: (target: Panel): void => setPanel((current) => (current === target ? null : target)),
    openModelPicker: (): void => { window.dispatchEvent(new Event('tuforge:open-model')) },
    toggleTheme: (): void => {
      const dark = document.documentElement.dataset.theme === 'dark'
      updatePrefs({ theme: dark ? 'light' : 'dark' })
    }
  }
  // 快捷键和事件订阅里要用最新的动作，但它们的监听只注册一次
  const actionsRef = useRef(actions)
  actionsRef.current = actions

  // ───────────── 快捷键 ─────────────
  // 命令菜单和快捷键共用这张表：每个操作怎么触发、按哪个键
  const shortcutRun = useRef<(action: ShortcutAction) => void>(() => {})
  shortcutRun.current = (action) => {
    switch (action) {
      case 'new-thread': actionsRef.current.newThread(); return
      case 'toggle-sidebar': updatePrefs({ sidebarCollapsed: !prefsRef.current.sidebarCollapsed }); return
      case 'next-attention': actionsRef.current.jumpToAttention(); return
      case 'command-menu': setDialog('command'); return
      case 'open-settings': setDialog('settings'); return
      case 'pick-workspace': void actionsRef.current.pickWorkspace(); return
      case 'show-shortcuts': setDialog('shortcuts'); return
      case 'toggle-terminal': actionsRef.current.togglePanel('terminal'); return
      case 'toggle-review': actionsRef.current.togglePanel('review'); return
      case 'toggle-browser': actionsRef.current.togglePanel('browser'); return
      case 'toggle-files': actionsRef.current.togglePanel('files'); return
      case 'focus-model': actionsRef.current.openModelPicker(); return
      default: return
    }
  }
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        // 弹层 → 面板 → 停止任务，一次只关一层
        if (consumeEscape()) return
        const target = document.activeElement
        if (isEditable(target)) {
          // 输入框里有字的时候 Esc 不当"停止"用，免得想清掉输入却把任务停了
          if (target.value) return
          target.blur()
          return
        }
        if (panelRef.current) {
          setPanel(null)
          return
        }
        const state = stateRef.current
        // 有待确认的调用：Esc 是拒绝这一次（任务接着跑）；没有才是停止整个任务
        if (state.approvals[state.activeId]) {
          void actionsRef.current.respond(false)
          return
        }
        if (isActiveThread(state.threads[state.activeId])) void actionsRef.current.stop()
        return
      }
      const action = matchShortcutWith(event, prefsRef.current.shortcutOverrides)
      if (action) {
        event.preventDefault()
        shortcutRun.current(action)
        return
      }
      // 焦点不在输入框和按钮上时，回车 = 同意当前这次工具调用
      if (event.key === 'Enter' && !event.isComposing && event.target instanceof HTMLElement && !event.target.closest('input, textarea, select, button, a, [contenteditable]')) {
        if (stateRef.current.approvals[stateRef.current.activeId]) {
          event.preventDefault()
          void actionsRef.current.respond(true)
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])
  const panelRef = useRef(panel)
  panelRef.current = panel

  const appCommands: AppCommand[] = shortcutsFor(prefs.language, prefs.shortcutOverrides).filter((item) => item.groupId === 'global' || item.groupId === 'panels').map((item) => ({
    id: item.action,
    label: item.label,
    hint: item.keys,
    run: () => shortcutRun.current(item.action)
  }))

  // ───────────── 当前线程的工作目录信息（分支名等） ─────────────
  const infoKey = active ? `${active.id}|${active.isolation}|${active.workspace ?? ''}|${active.worktree?.path ?? ''}|${active.state?.endedAt ?? ''}|${active.draft}` : ''
  useEffect(() => {
    if (!active) { setWorkspaceInfo(null); return }
    let cancelled = false
    api().workspaceInfo(active.id)
      .then((info) => { if (!cancelled) setWorkspaceInfo(info) })
      .catch(() => { if (!cancelled) setWorkspaceInfo(null) })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [infoKey])

  const dragPanel = useDragWidth(prefs.panelWidth, (next) => updatePrefs({ panelWidth: next }), 320, Math.max(360, Math.floor(window.innerWidth * 0.7)))

  if (!settings || !threads.booted) {
    return (
      <div className="boot">
        {bootError ? (
          <div className="boot-error" role="alert" data-testid="boot-error">
            <b>{tr('app.bootFailed')}</b>
            <p>{bootError}</p>
            <button type="button" className="btn btn-primary" data-testid="boot-retry" onClick={() => { void boot() }}>{tr('common.retry')}</button>
          </div>
        ) : (
          <><span className="logo-mark">T</span><span>{tr('app.booting')}</span></>
        )}
      </div>
    )
  }

  const approval = active ? threads.approvals[active.id] : undefined
  const runningCount = list.filter((thread) => isActiveThread(thread)).length

  return (
    <I18nProvider lang={prefs.language}>
    <div className={`app ${prefs.sidebarCollapsed ? 'app-sidebar-collapsed' : ''}`}>
      <Sidebar
        threads={list}
        activeId={threads.activeId}
        collapsed={prefs.sidebarCollapsed}
        query={search}
        onQuery={setSearch}
        workspace={settings.workspace}
        onPickWorkspace={actions.pickWorkspace}
        onSwitchWorkspace={actions.switchWorkspace}
        automationCount={automationCount}
        runningCount={runningCount}
        onOpenAutomations={() => setPanel('automations')}
        costToday={costToday}
        costLoaded={costLoaded}
        onOpenCost={() => setPanel('cost')}
        onOpenSettings={() => setDialog('settings')}
        theme={prefs.theme}
        onToggleTheme={actions.toggleTheme}
        onSelect={(sessionId) => dispatch({ type: 'select', sessionId })}
        onNew={actions.newThread}
        onTogglePin={actions.togglePin}
        onRename={(sessionId, title) => { void actions.renameThread(sessionId, title) }}
        onRemove={(sessionId) => { void actions.removeThread(sessionId) }}
        onFork={(sessionId) => { void actions.forkThread(sessionId) }}
        onToggleCollapsed={() => updatePrefs({ sidebarCollapsed: !prefs.sidebarCollapsed })}
      />
      <main className="main">
        {active ? (
          <>
            <TopBar
              thread={active}
              info={workspaceInfo}
              sidebarCollapsed={prefs.sidebarCollapsed}
              onToggleSidebar={() => updatePrefs({ sidebarCollapsed: !prefs.sidebarCollapsed })}
              panel={panel}
              onTogglePanel={actions.togglePanel}
              onRename={(title) => { void actions.renameThread(active.id, title) }}
              onExport={actions.exportThread}
              onRestoreCheckpoint={() => { void actions.restoreCheckpoint() }}
              onRemove={() => { void actions.removeThread(active.id) }}
              onRetry={() => { void actions.retry() }}
              onReveal={(path) => { if (path) api().revealPath(path).catch((err: unknown) => toast(errorMessage(err), 'error')) }}
            />
            <ChatView
              key={active.id}
              items={active.items}
              // 等审批的时候不算"在思考"：底下那张卡已经说明在等谁
              busy={isActiveThread(active) && !approval}
              empty={<EmptyState onPick={(text) => setDrafts((prev) => ({ ...prev, [active.id]: text }))} hasWorkspace={Boolean(settings.workspace)} />}
              // 还在跑的时候不给"重新回答"：这时点了只会被告知线程忙
              onRetry={isActiveThread(active) ? undefined : () => { void actions.retry() }}
            >
              {approval && <ApprovalCard approval={approval} onRespond={(ok) => { void actions.respond(ok) }} />}
            </ChatView>
            <ParallelCompare threads={list} active={active}
              onSelect={(sessionId) => dispatch({ type: 'select', sessionId })}
              onMerge={(sessionId) => { void actions.mergeParallel(sessionId) }} />
            <Composer
              value={drafts[active.id] ?? ''}
              onChange={(value) => setDrafts((prev) => ({ ...prev, [active.id]: value }))}
              onSend={(image) => { void onComposerSend(image) }}
              onStop={() => { void actions.stop() }}
              busy={isActiveThread(active)}
              followUps={followUpsOf(threads, active.id)}
              onUnqueue={actions.unqueue}
              isolation={active.draft ? prefs.isolation : active.isolation}
              isolationLocked={!active.draft}
              onIsolationChange={(mode) => updatePrefs({ isolation: mode })}
              settings={settings}
              onSaveSettings={saveSettings}
              planMode={prefs.planMode}
              onPlanMode={(next) => updatePrefs({ planMode: next })}
              nightQueue={prefs.nightQueue}
              onNightMode={(next) => updatePrefs({ nightQueue: next })}
              permissionMode={settings.permissionMode === 'ask' ? 'ask' : 'auto'}
              onPermissionMode={(mode) => { saveSettings({ permissionMode: mode }).catch((err: unknown) => toast(errorMessage(err), 'error')) }}
              sessionId={active.id}
              onOpenAutomations={() => setPanel('automations')}
              onToast={toast}
              onApproval={approval ? (ok) => { void actions.respond(ok) } : undefined}
              onParallel={actions.parallelDispatch}
              customTemplates={prefs.customTemplates}
              onSaveTemplate={(name, text) => updatePrefs({ customTemplates: [...prefs.customTemplates.filter((tpl) => tpl.name !== name), { id: uid(), name, text }] })}
              onDeleteTemplate={(id) => updatePrefs({ customTemplates: prefs.customTemplates.filter((tpl) => tpl.id !== id) })}
            />
            {nightQueued?.sessionId === active.id && (
              <div className="night-queued" data-testid="night-queued">
                <MoonStar size={14} />
                <span>{tr('app.nightQueued')}</span>
                <button type="button" className="btn btn-ghost" onClick={actions.sendNightQueued}>{tr('app.sendNow')}</button>
                <button type="button" className="btn btn-ghost" onClick={actions.cancelNightQueued}>{tr('app.cancelQueue')}</button>
              </div>
            )}
          </>
        ) : (
          <div className="main-empty">{tr('app.pickOrCreate')}</div>
        )}
      </main>
      {panel && active && (
        <>
          <div className="panel-resizer" onMouseDown={dragPanel} />
          <aside className="panel" style={{ width: prefs.panelWidth }} data-testid="side-panel" data-panel={panel}>
            <PanelHost
              panel={panel}
              thread={active}
              settings={settings}
              prefs={prefs}
              onUpdatePrefs={updatePrefs}
              browserRequest={browserRequest}
              automationSeed={automationSeed}
              onClose={() => setPanel(null)}
              onToast={toast}
              onInsertText={(text) => window.dispatchEvent(new CustomEvent('tuforge:insert-text', { detail: text }))}
              onSendToAgent={(text) => { void sendMessage(active.id, text) }}
              onAutomationSeedConsumed={() => setAutomationSeed(null)}
            />
          </aside>
        </>
      )}
      <Dialogs
        kind={dialog}
        settings={settings}
        prefs={prefs}
        onUpdatePrefs={updatePrefs}
        onSaveSettings={saveSettings}
        onClose={() => setDialog(null)}
        onToast={toast}
        appCommands={appCommands}
        onSlash={(command) => {
          setDialog(null)
          if (command.action) { void runCommand(command.action, ''); return }
          const fill = command.fill
          if (fill) {
            const sessionId = stateRef.current.activeId
            setDrafts((prev) => ({ ...prev, [sessionId]: fill }))
            window.dispatchEvent(new Event('tuforge:focus-input'))
          }
        }}
      />
      {confirmDialog}
      <ToastViewport items={toasts} onDismiss={dismiss} />
    </div>
    </I18nProvider>
  )
}
