// 三个进程共用的契约类型：主进程实现、preload 转发、渲染层调用。
// 只放类型，不放运行时代码，避免打包时把主进程代码带进渲染层。
import type { Message, Usage } from '../agent/types'
import type { BudgetStatus, DiscountWindowInfo } from '../../packages/cost-mcp/src/core'

/** 线程状态：运行中 / 待确认（等审批）/ 已完成 / 阻塞（出错、步数用尽、被停止） */
export type ThreadStatus = 'running' | 'awaiting' | 'done' | 'blocked'

export interface ThreadState {
  status: ThreadStatus
  /** 补充说明，如阻塞原因 */
  detail?: string
  startedAt?: number
  endedAt?: number
}

/** 侧栏列表里的一条线程 */
export interface ThreadInfo {
  id: string
  title: string
  /** 最近一次运行的状态；从没跑过的线程没有 */
  state?: ThreadState
  /** 绑定的项目目录；老线程要等下一次发消息才绑定 */
  workspace?: string
  isolation: IsolationMode
  worktree?: WorktreeInfo
  createdAt: number
  updatedAt: number
  /** 此刻是否正在跑 */
  running: boolean
  /** 这个线程用的模型（并行派发时每个线程不同）；没记录的老线程为空 */
  model?: string
  /** 并行派发组 id：同一组是同一任务派给多个模型 */
  parallelGroupId?: string
}

/** 老版本存在浏览器里的会话：首次启动时导入到应用数据目录 */
export interface LegacyThread {
  id: string
  title: string
  /** 旧界面上的聊天记录，只保留用户和助手的发言 */
  items: Array<{ kind: string; text: string }>
}

export type ReasoningEffort = 'low' | 'medium' | 'high'

/** 工作环境：直接改项目目录，或每个任务一个独立 git worktree */
export type IsolationMode = 'local' | 'worktree'

export interface Settings {
  preset: string
  baseUrl: string
  apiKey: string
  model: string
  workspace: string
  permissionMode?: string
  /** 推理强度；留空表示不发送该参数（保持服务商默认） */
  reasoningEffort?: ReasoningEffort | ''
  /** 创建工作树后执行的初始化命令，如 npm install；留空不执行 */
  worktreeSetup?: string
  /** 创建工作树时是否带入主检出的未提交改动 */
  worktreeCarryChanges?: boolean
  /** 语音转写模型名（走当前服务商的 /audio/transcriptions）；留空用 whisper-1 */
  voiceModel?: string
  /** 云端同步用的 GitHub Token；只存本地，绝不进同步内容，界面上只看到打码 */
  githubToken?: string
  /** 同步到的 Gist id；第一次推送后自动填上 */
  gistId?: string
  /** 上次同步成功时远端内容的更新时间（毫秒），冲突判断的基准 */
  syncBaseUpdatedAt?: number
  /** 本机设置最近一次改动的时间（毫秒），拉取冲突判断用 */
  settingsUpdatedAt?: number
}

export interface WorktreeInfo {
  /** 工作树目录 */
  path: string
  /** 工作树所在分支 */
  branch: string
  /** 创建时的起点分支 */
  base: string
  /** 主检出目录 */
  root: string
}

/** 主进程 → 渲染层的线程事件，全部带 sessionId，界面按线程路由 */
export type SessionEvent =
  | { sessionId: string; type: 'status'; status: ThreadStatus; detail?: string }
  | { sessionId: string; type: 'token'; text: string; channel: 'content' | 'reasoning' }
  | { sessionId: string; type: 'assistant'; message: Message }
  | { sessionId: string; type: 'tool-start'; id: string; name: string; args: Record<string, unknown> }
  | { sessionId: string; type: 'tool-end'; id: string; name: string; ok: boolean; content: string }
  | { sessionId: string; type: 'approval-request'; id: string; name: string; args: Record<string, unknown> }
  | { sessionId: string; type: 'compacted'; before: number; after: number; kept: number; summarized: number; truncated: number; summary?: string }
  | { sessionId: string; type: 'usage'; usage: Usage; cost: CostInfo }
  | { sessionId: string; type: 'error'; message: string }
  /** 系统提示，如"已创建工作树" */
  | { sessionId: string; type: 'notice'; message: string }
  | { sessionId: string; type: 'worktree'; worktree: WorktreeInfo }
  /** agent 调了 open_preview：让内置浏览器打开这个地址 */
  | { sessionId: string; type: 'preview'; url: string }
  /** 线程的标题、工作区、状态等变了（线程第一次出现也走它） */
  | { sessionId: string; type: 'thread-updated'; thread: ThreadInfo }

/** 主进程 → 渲染层的全局事件（不隶属于某个线程） */
export type AppEvent =
  | SessionEvent
  /** 定时任务新建了线程，界面要把它加到列表里（后续事件会引用这个 sessionId） */
  | { type: 'session-created'; sessionId: string; title: string }
  /** 这个线程没了（比如定时任务没能启动起来）：界面把它从列表里撤掉 */
  | { sessionId: string; type: 'thread-removed' }
  /** 右上角冒一条提示 */
  | { type: 'toast'; message: string; level?: 'info' | 'success' | 'error' }
  | { type: 'automations-changed' }
  | { type: 'terminal:data'; taskId: number; data: string }
  | { type: 'terminal:end'; taskId: number; exitCode: number }

export type ChatEvent = AppEvent

export interface CostInfo {
  amount: number
  currency: string
  /** 这次是否落在折扣时段 */
  discounted: boolean
  /** 是否匹配到了价格表；没有的话金额是 0 */
  priced: boolean
}

/** 后台任务（长驻命令，如开发服务器）输出 */
export interface TaskSnapshot {
  id: number
  command: string
  running: boolean
  exitCode: number | null
  startedAt: number
}

export type ReviewScope = 'unstaged' | 'staged' | 'branch'

/** 对一个改动块能做的操作：接受（暂存）/ 取消暂存 / 放弃（还原）；revert-staged 是"取消暂存并从工作区撤回" */
export type ReviewHunkAction = 'stage' | 'unstage' | 'revert' | 'revert-staged'
export type ReviewFileAction = 'stage' | 'unstage' | 'revert'
/** 全部操作。revert 是放弃所有未提交的改动（暂存的和没暂存的一起） */
export type ReviewAllAction = 'stage' | 'unstage' | 'revert'

export interface DiffLine {
  type: 'add' | 'del' | 'ctx'
  oldNo: number | null
  newNo: number | null
  text: string
}

export interface DiffHunk {
  /** 内容哈希，操作时回传用来确认块没变 */
  id: string
  header: string
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  lines: DiffLine[]
}

export interface ReviewFile {
  path: string
  status: 'A' | 'D' | 'M'
  binary: boolean
  additions: number
  deletions: number
  /** 未跟踪的新文件（按块放弃走代码直接删行，不走 git apply） */
  untracked: boolean
  /** 改动过大，界面默认折叠 */
  tooLarge: boolean
  hunks: DiffHunk[]
}

export interface ReviewDiff {
  scope: ReviewScope
  branch: string
  upstream: string | null
  /** 领先 / 落后上游的提交数；没有上游时为 null */
  ahead: number | null
  behind: number | null
  /** branch 视图的对比基点 */
  base: string | null
  files: ReviewFile[]
  /** 没法给出 diff 的原因，比如工作区不是 Git 仓库 */
  error?: string
}

export interface RecentCommit {
  hash: string
  subject: string
}

/**
 * 所有 IPC 的统一返回：成功 { ok, data }，失败 { ok, error }。
 * 不让 handler 直接 reject —— 那样界面拿到的是 "Error invoking remote method 'x': Error: ..." 这种带前缀的文本。
 * preload 会把失败的情况重新变成抛错，所以渲染层用起来还是 await + catch。
 */
export type Result<T> = { ok: true; data: T } | { ok: false; error: string }

export type Schedule =
  | { kind: 'once'; at: string }
  | { kind: 'interval'; minutes: number }
  | { kind: 'daily'; time: string }
  | { kind: 'weekly'; weekday: number; time: string }

export interface Automation {
  id: string
  name: string
  prompt: string
  /** 要唤醒的线程；留空表示每次运行都新开一个线程 */
  sessionId: string
  schedule: Schedule
  /** 新开线程时的工作环境；唤醒已有线程时沿用该线程自己的 */
  isolation?: IsolationMode
  enabled: boolean
  createdAt: number
  lastRunAt?: number
  nextRunAt?: number
  runCount: number
  /** 最近一次运行的结果说明 */
  lastResult?: string
}

/** 某个线程的工作环境信息 */
export interface WorkspaceInfo {
  /** 用户选的项目目录 */
  root: string
  /** 实际干活的目录：本地模式就是 root，工作树模式是 worktree.path */
  workspace: string
  isolation: IsolationMode
  worktree: WorktreeInfo | null
  /** 实际干活目录所在的 Git 仓库根；不是 Git 仓库时为 null */
  repo: string | null
  /** 实际干活目录当前的分支名；不是 Git 仓库时为 null */
  branch: string | null
}

export interface CostDay {
  day: string
  tokens: number
  /** 按币种分开 */
  costs: Record<string, number>
}

/** 界面上"近 N 天用量"要的数据 */
export interface CostSummary {
  days: CostDay[]
  tokens: number
  costs: Record<string, number>
  budget: BudgetStatus[]
  /** 当前服务商此刻的折扣时段情况；没配置折扣为 null */
  discount: DiscountWindowInfo | null
}

/** 插件市场（本地精选清单）里的一项，定义在引擎层 marketplace.ts */
export type { MarketplaceItem } from '../agent/marketplace'
/** 云端同步（GitHub Gist）的结果与内容，定义在引擎层 gist-sync.ts */
export type { SyncPayload, SyncPrefs, SyncResult } from '../agent/gist-sync'

/** 界面提交上来的定时任务（还没有 id 和运行记录） */
export interface AutomationInput {
  id?: string
  name: string
  prompt: string
  /** 要唤醒的线程；留空表示每次新开线程 */
  sessionId: string
  schedule: Schedule
  isolation?: IsolationMode
  enabled: boolean
}
