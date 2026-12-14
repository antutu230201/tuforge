// 线程列表和每个线程的聊天记录。所有状态变化都经过这里，组件只管发起动作和画出来。
// 关键规则：事件一律按 sessionId 路由；不认识的线程的事件直接丢掉，绝不写到当前线程里。
import type { ChatEvent, IsolationMode, ThreadInfo, ThreadState, WorktreeInfo } from '../../shared/types'
import type { Message } from '../../agent/types'
import { titleFromMessage } from '../../shared/title'
import { applyEvent, itemsFromMessages, isActive, type ChatItem } from './chat-items'

/** 等用户确认的一次工具调用 */
export interface Approval {
  id: string
  name: string
  args: Record<string, unknown>
}

/** 排队追问：任务运行中输入的消息，这一轮结束后自动发送 */
export interface FollowUp {
  id: string
  sessionId: string
  text: string
}

export interface ThreadData {
  id: string
  title: string
  /** 还没发过消息，主进程里没有记录 */
  draft: boolean
  /** 标题是用户亲手改的：不被自动生成的标题覆盖 */
  customTitle: boolean
  pinned: boolean
  items: ChatItem[]
  /** 历史是否已从主进程加载（草稿线程没有历史，算已加载） */
  loaded: boolean
  /**
   * 主进程已经认下这个线程（有它的记录）。本地新建的草稿和列表里读回来的都是；
   * 定时任务新建的线程要等主进程的 thread-updated，在那之前别去拉历史（多半还没落盘）
   */
  ready: boolean
  /** 历史加载完之前先到的事件，加载后按顺序补上 */
  pending: ChatEvent[]
  state?: ThreadState
  workspace?: string
  isolation: IsolationMode
  worktree?: WorktreeInfo
  createdAt: number
  updatedAt: number
  /** 不在看这个线程的时候，它有了需要你留意的变化 */
  unread: boolean
  /** 这个线程用的模型（并行派发时各线程不同） */
  model?: string
  /** 并行派发组 id */
  parallelGroupId?: string
}

export interface ThreadsState {
  /** 还没从主进程拿到线程列表：这时到的事件先攒着，拿到后重放 */
  booted: boolean
  backlog: ChatEvent[]
  activeId: string
  /** 最近开始活动的排在前面（置顶的另算） */
  order: string[]
  threads: Record<string, ThreadData>
  /** 每个线程最多一个待处理的审批 */
  approvals: Record<string, Approval>
  followUps: FollowUp[]
}

export type ThreadsAction =
  | { type: 'boot'; threads: ThreadInfo[]; pinned: string[]; activeId?: string }
  | { type: 'create'; id: string; model?: string; parallelGroupId?: string; select?: boolean }
  | { type: 'select'; sessionId: string }
  | { type: 'event'; event: ChatEvent }
  /** 一批事件按顺序处理。流式输出很密，界面攒一小批再一起进来 */
  | { type: 'events'; events: ChatEvent[] }
  | { type: 'history'; sessionId: string; messages: Message[] }
  /** 重新生成：撤掉最后一轮的回答（最后一条用户消息之后的部分），用户的话留着 */
  | { type: 'truncate-turn'; sessionId: string }
  /** 没能重新生成：把撤掉的回答放回去 */
  | { type: 'restore-turn'; sessionId: string; items: ChatItem[] }
  | { type: 'upsert'; thread: ThreadInfo }
  /** 分叉出来的新线程：插到列表最前并直接切过去看 */
  | { type: 'insert'; thread: ThreadInfo }
  | { type: 'rename'; sessionId: string; title: string }
  | { type: 'remove'; sessionId: string }
  | { type: 'toggle-pin'; sessionId: string }
  | { type: 'queue'; followUp: FollowUp }
  | { type: 'unqueue'; id: string }
  /** 用户发出一条消息：先记到界面上，不等主进程 */
  | { type: 'sent'; sessionId: string; text: string; image?: string }
  /** 没发出去（没选工作区、没填 Key…）：撤掉刚记的消息并说明原因 */
  | { type: 'send-failed'; sessionId: string; text: string; error: string }
  | { type: 'resolve-approval'; sessionId: string }

export const initialThreadsState: ThreadsState = {
  booted: false,
  backlog: [],
  activeId: '',
  order: [],
  threads: {},
  approvals: {},
  followUps: []
}

const DRAFT_TITLE = '新任务'
const isAttention = (status: ThreadState['status'] | undefined): boolean =>
  status === 'awaiting' || status === 'running' || status === 'blocked'

function fromInfo(info: ThreadInfo, pinned: boolean): ThreadData {
  return {
    id: info.id,
    title: info.title,
    draft: false,
    customTitle: false,
    pinned,
    items: [],
    loaded: false,
    ready: true,
    pending: [],
    state: info.state,
    workspace: info.workspace,
    isolation: info.isolation ?? 'local',
    worktree: info.worktree,
    createdAt: info.createdAt,
    updatedAt: info.updatedAt,
    unread: false,
    model: info.model,
    parallelGroupId: info.parallelGroupId
  }
}

function draftThread(id: string, title: string = DRAFT_TITLE): ThreadData {
  const now = Date.now()
  return {
    id,
    title,
    draft: true,
    customTitle: false,
    pinned: false,
    items: [],
    loaded: true,
    ready: true,
    pending: [],
    isolation: 'local',
    createdAt: now,
    updatedAt: now,
    unread: false
  }
}

/** 更新一个线程（没有变化就返回原 state，省得白重渲染）。可选：同时挪到列表最前、清掉未读 */
function patch(state: ThreadsState, thread: ThreadData, changes: Partial<ThreadData>, moveToTop = false): ThreadsState {
  const keys = Object.keys(changes) as (keyof ThreadData)[]
  if (keys.every((key) => changes[key] === thread[key])) return state
  const next: ThreadData = { ...thread, ...changes }
  if (moveToTop) {
    const order = [thread.id, ...state.order.filter((id) => id !== thread.id)]
    return { ...state, threads: { ...state.threads, [thread.id]: next }, order }
  }
  return { ...state, threads: { ...state.threads, [thread.id]: next } }
}

/** status 事件只带状态和说明，起止时间由界面记：开始运行的那一刻、停下的那一刻 */
function mergeState(prev: ThreadState | undefined, status: ThreadState['status'], detail?: string): ThreadState {
  const active = status === 'running' || status === 'awaiting'
  const wasActive = isActive(prev?.status)
  return {
    status,
    startedAt: active ? (wasActive ? prev!.startedAt : Date.now()) : prev?.startedAt,
    ...(active ? {} : { endedAt: Date.now() }),
    ...(detail ? { detail } : {})
  }
}

/** 最后一轮从哪里开始：最后一个用户气泡的位置。没有用户消息就是 -1（和主进程 retry 的判断一致） */
export const lastTurnStart = (items: ChatItem[]): number => {
  for (let i = items.length - 1; i >= 0; i--) if (items[i].kind === 'user') return i
  return -1
}

/** 把一个线程相关的事件并进状态。调用前要保证线程存在 */
function reduceEvent(state: ThreadsState, thread: ThreadData, event: ChatEvent): ThreadsState {
  if (event.type === 'thread-updated') {
    const info = event.thread
    return patch(state, thread, {
      draft: false,
      ready: true,
      // 用户亲手改的标题不被自动生成的覆盖
      title: thread.customTitle ? thread.title : info.title,
      state: info.state,
      workspace: info.workspace ?? thread.workspace,
      isolation: info.isolation ?? thread.isolation,
      worktree: info.worktree,
      model: info.model ?? thread.model,
      parallelGroupId: info.parallelGroupId ?? thread.parallelGroupId,
      createdAt: info.createdAt || thread.createdAt,
      updatedAt: Math.max(thread.updatedAt, info.updatedAt)
    })
  }
  // 只是给界面看的信号（打开内置浏览器），不改线程数据
  if (event.type === 'preview') return state

  // 状态点和审批卡什么时候都要立刻生效，不管历史加载了没有
  let next = state
  if (event.type === 'status') {
    next = patch(state, thread, { state: mergeState(thread.state, event.status, event.detail) })
    if (next !== state) {
      // 别的线程需要你留意时标个未读
      if (thread.id !== state.activeId && event.status !== 'running' && isAttention(event.status)) {
        next = { ...next, threads: { ...next.threads, [thread.id]: { ...next.threads[thread.id], unread: true } } }
      }
      // 离开"待确认"说明审批已经有结果了
      if (event.status !== 'awaiting' && next.approvals[thread.id]) {
        const approvals = { ...next.approvals }
        delete approvals[thread.id]
        next = { ...next, approvals }
      }
    }
  } else if (event.type === 'approval-request') {
    next = { ...state, approvals: { ...state.approvals, [thread.id]: { id: event.id, name: event.name, args: event.args } } }
  }

  if (!thread.loaded) {
    // 历史还没加载：事件照样攒着，加载完再按顺序补到聊天记录里
    const cur = next.threads[thread.id]
    return patch(next, cur, { pending: [...cur.pending, event] })
  }
  const cur = next.threads[thread.id]
  const items = withElapsed(applyEvent(cur.items, event), event, cur.state)
  return patch(next, cur, { items })
}

/**
 * 用量那一行顺便记下这一轮跑了多久。
 * 用量事件在最终状态之前到，那时线程还处于运行中，"现在 - 开始时间"就是耗时
 */
function withElapsed(items: ChatItem[], event: ChatEvent, state: ThreadState | undefined): ChatItem[] {
  if (event.type !== 'usage' || !state?.startedAt) return items
  const last = items[items.length - 1]
  if (last?.kind !== 'usage' || last.seconds !== undefined) return items
  const seconds = Math.max(0, Math.round((Date.now() - state.startedAt) / 1000))
  return [...items.slice(0, -1), { ...last, seconds }]
}

function applyIncoming(state: ThreadsState, event: ChatEvent): ThreadsState {
  if (event.type === 'session-created') {
    if (state.threads[event.sessionId]) return state
    // 主进程还没把这个线程落盘（它接下来才发消息）：先占个位，事件照常攒着，等它来确认
    const thread: ThreadData = { ...draftThread(event.sessionId, event.title || DRAFT_TITLE), draft: false, loaded: false, ready: false }
    return {
      ...state,
      threads: { ...state.threads, [thread.id]: thread },
      order: [thread.id, ...state.order]
    }
  }
  // 主进程说这个线程没了（比如定时任务没能启动起来）：界面别留着一个空壳
  if (event.type === 'thread-removed') {
    return threadsReducer(state, { type: 'remove', sessionId: event.sessionId })
  }
  const sessionId = (event as { sessionId?: string }).sessionId
  const thread = sessionId ? state.threads[sessionId] : undefined
  if (!thread) return state
  return reduceEvent(state, thread, event as ChatEvent)
}

export function threadsReducer(state: ThreadsState, action: ThreadsAction): ThreadsState {
  switch (action.type) {
    case 'boot': {
      const threads: Record<string, ThreadData> = {}
      const order = [...action.threads]
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map((info) => info.id)
      for (const info of action.threads) threads[info.id] = fromInfo(info, action.pinned.includes(info.id))
      let next: ThreadsState = {
        ...state,
        booted: true,
        backlog: [],
        order,
        threads,
        // 上次停在的线程还在就用它，否则用最近的那个
        activeId: action.activeId && threads[action.activeId] ? action.activeId : (order[0] ?? '')
      }
      // 启动过程中攒下的事件按原顺序重放
      for (const event of state.backlog) next = applyIncoming(next, event)
      return next
    }
    case 'create': {
      if (state.threads[action.id]) return action.select === false ? state : { ...state, activeId: action.id }
      const thread = { ...draftThread(action.id), model: action.model, parallelGroupId: action.parallelGroupId }
      return {
        ...state,
        activeId: action.select === false && state.activeId ? state.activeId : thread.id,
        threads: { ...state.threads, [thread.id]: thread },
        order: [thread.id, ...state.order]
      }
    }
    case 'select': {
      if (!state.threads[action.sessionId] || state.activeId === action.sessionId) return state
      const current = state.threads[action.sessionId]
      return {
        ...patch(state, current, { unread: false }),
        activeId: action.sessionId
      }
    }
    case 'event':
      return state.booted ? applyIncoming(state, action.event) : { ...state, backlog: [...state.backlog, action.event] }
    case 'events': {
      let next = state
      for (const event of action.events) next = threadsReducer(next, { type: 'event', event })
      return next
    }
    case 'history': {
      const thread = state.threads[action.sessionId]
      if (!thread) return state
      let next = patch(state, thread, { loaded: true, pending: [], items: itemsFromMessages(action.messages) })
      for (const event of thread.pending) next = reduceEvent(next, next.threads[thread.id], event)
      return next
    }
    case 'upsert': {
      const existing = state.threads[action.thread.id]
      if (existing) return reduceEvent(state, existing, { sessionId: existing.id, type: 'thread-updated', thread: action.thread })
      return { ...state, threads: { ...state.threads, [action.thread.id]: fromInfo(action.thread, false) }, order: [...state.order, action.thread.id] }
    }
    case 'insert': {
      if (state.threads[action.thread.id]) return { ...state, activeId: action.thread.id }
      return {
        ...state,
        activeId: action.thread.id,
        threads: { ...state.threads, [action.thread.id]: fromInfo(action.thread, false) },
        order: [action.thread.id, ...state.order]
      }
    }
    case 'truncate-turn': {
      const thread = state.threads[action.sessionId]
      if (!thread) return state
      const at = lastTurnStart(thread.items)
      // 用户的话留着：主进程重发时不会再补一个用户气泡
      return at < 0 ? state : patch(state, thread, { items: thread.items.slice(0, at + 1) })
    }
    case 'restore-turn': {
      const thread = state.threads[action.sessionId]
      return thread ? patch(state, thread, { items: [...thread.items, ...action.items] }) : state
    }
    case 'rename': {
      const thread = state.threads[action.sessionId]
      if (!thread) return state
      return patch(state, thread, { title: action.title, customTitle: true })
    }
    case 'remove': {
      if (!state.threads[action.sessionId]) return state
      const threads = { ...state.threads }
      delete threads[action.sessionId]
      const order = state.order.filter((id) => id !== action.sessionId)
      const approvals = { ...state.approvals }
      delete approvals[action.sessionId]
      return {
        ...state,
        threads,
        order,
        approvals,
        followUps: state.followUps.filter((f) => f.sessionId !== action.sessionId),
        activeId: state.activeId === action.sessionId ? (order[0] ?? '') : state.activeId
      }
    }
    case 'toggle-pin': {
      const thread = state.threads[action.sessionId]
      return thread ? patch(state, thread, { pinned: !thread.pinned }) : state
    }
    case 'queue':
      return { ...state, followUps: [...state.followUps, action.followUp] }
    case 'unqueue':
      return { ...state, followUps: state.followUps.filter((f) => f.id !== action.id) }
    case 'sent': {
      const thread = state.threads[action.sessionId]
      if (!thread) return state
      const item: ChatItem = { kind: 'user', id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, text: action.text, ...(action.image ? { image: action.image } : {}) }
      return patch(
        state,
        thread,
        {
          items: [...thread.items, item],
          // 草稿线程先按消息起个名字，主进程定了标题后以它为准
          title: thread.draft && !thread.customTitle ? titleFromMessage(action.text) : thread.title,
          updatedAt: Date.now()
        },
        true
      )
    }
    case 'send-failed': {
      const thread = state.threads[action.sessionId]
      if (!thread) return state
      const items = [...thread.items]
      const last = items[items.length - 1]
      // 撤掉那条没发出去的消息（文字由界面放回输入框）
      if (last?.kind === 'user' && last.text === action.text) items.pop()
      items.push({ kind: 'error', id: `local-${Date.now()}`, text: action.error })
      return patch(state, thread, { items })
    }
    case 'resolve-approval': {
      if (!state.approvals[action.sessionId]) return state
      const approvals = { ...state.approvals }
      delete approvals[action.sessionId]
      return { ...state, approvals }
    }
    default:
      return state
  }
}

// ───────────── 给组件用的查询 ─────────────

/** 列表里的顺序：置顶的在前，其余按最近活动 */
export function orderedThreads(state: ThreadsState): ThreadData[] {
  const all = state.order.map((id) => state.threads[id]).filter(Boolean)
  return [...all.filter((t) => t.pinned), ...all.filter((t) => !t.pinned)]
}

export const isActiveThread = (thread: ThreadData | undefined): boolean => isActive(thread?.state?.status)

/** 历史还没从主进程拿过（拿过一次就一直留着） */
export const needsHistory = (thread: ThreadData | undefined): boolean => Boolean(thread && !thread.loaded && thread.ready)

/**
 * Ctrl+Alt+A 跳到下一个需要你留意的线程，从当前线程往下找，绕一圈，不回到自己。
 * 先在"非要你出面不可"的线程之间转（待确认、阻塞）；都处理完了，再轮到运行中的和有未读的。
 * 没有就返回 null。
 */
export function nextAttention(state: ThreadsState): ThreadData | null {
  const list = orderedThreads(state)
  const start = Math.max(0, list.findIndex((t) => t.id === state.activeId))
  const needsYou = (thread: ThreadData): boolean => thread.state?.status === 'awaiting' || thread.state?.status === 'blocked'
  const worthALook = (thread: ThreadData): boolean => needsYou(thread) || thread.state?.status === 'running' || thread.unread
  for (const pick of [needsYou, worthALook]) {
    for (let step = 1; step < list.length; step++) {
      const thread = list[(start + step) % list.length]
      if (pick(thread)) return thread
    }
  }
  return null
}

/** 某个线程排队的追问 */
export const followUpsOf = (state: ThreadsState, sessionId: string): FollowUp[] => state.followUps.filter((f) => f.sessionId === sessionId)


/** 状态总览计数：侧栏顶部汇总用 */
export type StatusFilter = 'all' | 'running' | 'awaiting' | 'done' | 'blocked'
export function statusCounts(threads: ThreadData[]): Record<StatusFilter, number> {
  const counts: Record<StatusFilter, number> = { all: threads.length, running: 0, awaiting: 0, done: 0, blocked: 0 }
  for (const thread of threads) {
    const status = thread.state?.status
    if (status && status in counts) counts[status as Exclude<StatusFilter, 'all'>]++
  }
  return counts
}
export const matchesStatus = (thread: ThreadData, filter: StatusFilter): boolean =>
  filter === 'all' || thread.state?.status === filter
