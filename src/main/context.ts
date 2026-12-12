// 主进程里各模块共享的东西，IPC 处理器都从这里拿
import type { BrowserWindow } from 'electron'
import type { ChatEvent, Settings } from '../shared/types'
import type { BackgroundTasks } from '../agent/background'
import type { AutomationStore, Scheduler } from './automations'
import type { RunManager } from './run-manager'
import type { SessionStore } from './store'

export interface AppContext {
  userData: string
  settingsFile: string
  /** 成本账本文件（和成本管家 MCP 共用） */
  costFile: string
  /** 所有工作树的根目录 */
  worktreeRoot: string
  store: SessionStore
  runs: RunManager
  background: BackgroundTasks
  automations: AutomationStore
  scheduler: Scheduler
  getWindow: () => BrowserWindow | null
  /** 给主窗口发事件 */
  emit: (event: ChatEvent) => void
  settings: () => Settings
  /** 主进程的 fetch：走 Chromium 网络栈，会用系统代理 */
  fetch: typeof fetch
}
