// preload：把主进程的能力以类型安全的方式暴露给界面。
// 所有调用都走统一的 Result 协议：失败时在这里重新变成抛错，界面用起来就是普通的 await + catch。
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { Message } from '../agent/types'
import type { ExtensionInfo } from '../agent/extensions'
import type { SendOptions } from '../main/run-manager'
import type {
  Automation, AutomationInput, ChatEvent, CostSummary, LegacyThread, MarketplaceItem, RecentCommit, ReviewAllAction, ReviewDiff,
  ReviewFileAction, ReviewHunkAction, ReviewScope, Result, Settings, SyncPrefs, SyncResult, TaskSnapshot, ThreadInfo, ThreadState, WorkspaceInfo
} from '../shared/types'

async function call<T>(channel: string, ...args: unknown[]): Promise<T> {
  const result = (await ipcRenderer.invoke(channel, ...args)) as Result<T>
  if (!result.ok) throw new Error(result.error)
  return result.data
}

export const api = {
  // ── 设置 ──
  getSettings: (): Promise<Settings> => call('settings:get'),
  saveSettings: (patch: Partial<Settings>): Promise<Settings> => call('settings:save', patch),
  testConnection: (): Promise<{ ok: boolean; models?: string[]; message?: string }> => call('settings:test'),
  importCcswitch: (): Promise<{ baseUrl: string; apiKey: string; model: string; source: string } | null> => call('settings:import-ccswitch'),
  pickWorkspace: (): Promise<string> => call('workspace:pick'),
  appVersion: (): Promise<string> => call('app:version'),
  /** 应用数据目录（设置、对话记录、成本账本、工作树都在这里） */
  userDataPath: (): Promise<string> => call('app:user-data'),
  /** 在系统文件管理器里打开工作区或工作树目录 */
  revealPath: (path: string): Promise<boolean> => call('app:reveal', path),
  /** 导出文件：主进程弹保存对话框写文件，返回保存路径；取消返回空串 */
  exportFile: (filename: string, content: string): Promise<string> => call('app:export-file', filename, content),
  /** 语音转写：录音 base64 发给主进程，主进程用当前服务商的接口转成文字（Key 不进界面层） */
  transcribeVoice: (audioBase64: string, mimeType: string): Promise<string> => call('voice:transcribe', audioBase64, mimeType),
  /** 当前工作区会加载的 Skills / MCP 清单 */
  listExtensions: (): Promise<ExtensionInfo[]> => call('extensions:list'),
  /** 插件市场（本地精选清单）及每项装没装 */
  listMarketplace: (): Promise<MarketplaceItem[]> => call('marketplace:list'),
  installMarketplace: (id: string): Promise<MarketplaceItem[]> => call('marketplace:install', id),
  uninstallMarketplace: (id: string): Promise<MarketplaceItem[]> => call('marketplace:uninstall', id),
  /** 云端同步：推送到自己的 Gist（不含 API Key / Token）；force 是冲突确认后强行覆盖 */
  syncPush: (prefs: SyncPrefs, force = false): Promise<SyncResult> => call('sync:push', prefs, force),
  syncPull: (force = false): Promise<SyncResult> => call('sync:pull', force),
  clearGithubToken: (): Promise<Settings> => call('sync:clear-token'),

  // ── 对话 ──
  /** 所有线程（按最近更新排序）。不含消息内容，历史在打开时按需加载 */
  listThreads: (): Promise<ThreadInfo[]> => call('chat:list'),
  threadMessages: (sessionId: string): Promise<Message[]> => call('chat:messages', sessionId),
  forkThread: (sessionId: string): Promise<ThreadInfo> => call('chat:fork', sessionId),
  renameThread: (sessionId: string, title: string): Promise<ThreadInfo> => call('chat:rename', sessionId, title),
  /** 把老版本存在浏览器里的会话导入进来，返回新导入的条数 */
  importLegacyThreads: (threads: LegacyThread[]): Promise<number> => call('chat:import-legacy', threads),
  sendChat: (sessionId: string, text: string, image?: string, options?: SendOptions): Promise<boolean> =>
    call('chat:send', sessionId, text, image, options),
  stopChat: (sessionId: string): Promise<boolean> => call('chat:stop', sessionId),
  retryChat: (sessionId: string): Promise<boolean> => call('chat:retry', sessionId),
  resetChat: (sessionId: string): Promise<boolean> => call('chat:reset', sessionId),
  /** 所有线程当前的状态，启动时用来恢复侧栏的状态点 */
  threadStates: (): Promise<Record<string, ThreadState>> => call('chat:statuses'),
  respondApproval: (sessionId: string, id: string, ok: boolean): Promise<boolean> => call('approval:respond', sessionId, id, ok),
  /** 订阅主进程事件；返回取消订阅的函数 */
  onChatEvent: (cb: (event: ChatEvent) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, payload: ChatEvent): void => cb(payload)
    ipcRenderer.on('chat:event', listener)
    return () => ipcRenderer.removeListener('chat:event', listener)
  },

  // ── 工作区 ──
  workspaceInfo: (sessionId: string): Promise<WorkspaceInfo> => call('workspace:info', sessionId),
  listFiles: (sessionId: string): Promise<string[]> => call('workspace:files', sessionId),
  readFile: (sessionId: string, rel: string): Promise<string> => call('workspace:read', sessionId, rel),
  listBranches: (sessionId: string): Promise<string[]> => call('workspace:branches', sessionId),
  restoreCheckpoint: (sessionId: string): Promise<string> => call('checkpoint:restore', sessionId),

  // ── 终端 ──
  startTerminal: (sessionId: string, command: string): Promise<TaskSnapshot> => call('terminal:start', sessionId, command),
  /** 某个后台任务到目前为止的全部输出 */
  readTerminal: (taskId: number): Promise<string> => call('terminal:read', taskId),
  stopTerminal: (taskId: number): Promise<boolean> => call('terminal:stop', taskId),
  terminalTasks: (): Promise<TaskSnapshot[]> => call('terminal:tasks'),
  /** 清掉已经结束的后台任务记录，返回清掉的条数 */
  clearTerminal: (): Promise<number> => call('terminal:clear'),

  // ── Review ──
  reviewDiff: (sessionId: string, scope: ReviewScope): Promise<ReviewDiff> => call('review:diff', sessionId, scope),
  reviewHunk: (sessionId: string, action: ReviewHunkAction, path: string, hunkId: string): Promise<boolean> =>
    call('review:hunk', sessionId, action, path, hunkId),
  reviewFile: (sessionId: string, action: ReviewFileAction, path: string): Promise<boolean> => call('review:file', sessionId, action, path),
  reviewAll: (sessionId: string, action: ReviewAllAction): Promise<boolean> => call('review:all', sessionId, action),
  reviewCommit: (sessionId: string, message: string): Promise<{ hash: string; subject: string }> => call('review:commit', sessionId, message),
  reviewPush: (sessionId: string): Promise<{ branch: string }> => call('review:push', sessionId),
  reviewMerge: (sessionId: string): Promise<{ target: string }> => call('review:merge', sessionId),
  reviewCommits: (sessionId: string): Promise<RecentCommit[]> => call('review:commits', sessionId),
  worktreeInspect: (sessionId: string): Promise<{ dirty: number; unmerged: number }> => call('worktree:inspect', sessionId),
  worktreeRemove: (sessionId: string, deleteBranch: boolean): Promise<boolean> => call('worktree:remove', sessionId, deleteBranch),

  // ── 内置浏览器 ──
  /** 探测本机正在监听的常见开发服务器端口 */
  detectDevServers: (): Promise<string[]> => call('browser:detect'),
  openExternal: (url: string): Promise<boolean> => call('browser:open-external', url),

  // ── 定时任务 ──
  listAutomations: (): Promise<Automation[]> => call('automation:list'),
  saveAutomation: (input: AutomationInput): Promise<Automation[]> => call('automation:save', input),
  removeAutomation: (id: string): Promise<Automation[]> => call('automation:remove', id),
  runAutomationNow: (id: string): Promise<Automation[]> => call('automation:run-now', id),

  // ── 成本 ──
  costSummary: (days = 7): Promise<CostSummary> => call('cost:summary', days),
  /** 把成本管家写进 ~/.tuforge/mcp.json */
  installCostMcp: (): Promise<{ added: boolean; file: string }> => call('cost:install')
}

contextBridge.exposeInMainWorld('tuforge', api)

export type TuForgeApi = typeof api
