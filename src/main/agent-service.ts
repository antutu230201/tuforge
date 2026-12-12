// 主进程的装配：建好各模块，注册所有 IPC。
import { app, net, type BrowserWindow } from 'electron'
import { join } from 'node:path'
import { BackgroundTasks } from '../agent/background'
import { closeMcpClients } from '../agent/mcp'
import { defaultLedgerFile } from '../../packages/cost-mcp/src/store'
import { AutomationStore, Scheduler } from './automations'
import type { AppContext } from './context'
import { registerAutomationIpc } from './ipc/automation'
import { registerBrowserIpc } from './ipc/browser'
import { registerChatIpc } from './ipc/chat'
import { registerReviewIpc } from './ipc/review'
import { registerSettingsIpc } from './ipc/settings'
import { registerTerminalIpc } from './ipc/terminal'
import { registerWorkspaceIpc } from './ipc/workspace'
import { RunManager } from './run-manager'
import { loadSettings, SessionStore } from './store'

export function registerAgentIpc(getWindow: () => BrowserWindow | null): AppContext {
  const userData = app.getPath('userData')
  const settingsFile = join(userData, 'settings.json')
  const worktreeRoot = join(userData, 'worktrees')

  const emit: AppContext['emit'] = (event) => {
    const win = getWindow()
    if (win && !win.isDestroyed()) win.webContents.send('chat:event', event)
  }
  const settings = (): ReturnType<typeof loadSettings> => loadSettings(settingsFile)
  const background = new BackgroundTasks()
  const store = SessionStore.load(join(userData, 'sessions.json'))
  const runs = new RunManager({
    store,
    settings,
    emit,
    worktreeRoot,
    checkpointRoot: join(userData, 'checkpoints'),
    background,
    openPreview: (sessionId, url) => emit({ sessionId, type: 'preview', url }),
    // Chromium 的网络栈：会用系统代理
    fetchImpl: net.fetch as typeof fetch
  })
  const automations = new AutomationStore(join(userData, 'automations.json'))
  const scheduler = new Scheduler({ store: automations, runs, emit })
  runs.onFinished((sessionId, state) => scheduler.noteFinished(sessionId, state))

  // 终端面板和 agent 的后台命令共用一个任务管理器，输出实时推给界面
  background.onData = (task, chunk) => emit({ type: 'terminal:data', taskId: task.id, data: chunk })
  background.onEnd = (task) => emit({ type: 'terminal:end', taskId: task.id, exitCode: task.exitCode ?? -1 })

  const ctx: AppContext = {
    userData,
    settingsFile,
    costFile: defaultLedgerFile(),
    worktreeRoot,
    store,
    runs,
    background,
    automations,
    scheduler,
    getWindow,
    emit,
    settings,
    // Chromium 的网络栈：会用系统代理
    fetch: net.fetch as typeof fetch
  }

  registerSettingsIpc(ctx)
  registerChatIpc(ctx)
  registerWorkspaceIpc(ctx)
  registerTerminalIpc(ctx)
  registerReviewIpc(ctx)
  registerBrowserIpc(ctx)
  registerAutomationIpc(ctx)

  scheduler.start()
  return ctx
}

/** 退出前收尾：停调度、结束后台进程（不然开发服务器会变成孤儿继续占着端口）、关掉 MCP 子进程 */
export async function shutdown(ctx: AppContext | null): Promise<void> {
  if (!ctx) return
  ctx.scheduler.stop()
  await ctx.background.stopAll()
  await closeMcpClients()
}
