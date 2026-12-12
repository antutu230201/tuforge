// 终端面板的 IPC：跑命令、流式输出、后台任务列表
import type { AppContext } from '../context'
import { handle, requireString, trustMainWindow } from './util'

export function registerTerminalIpc(ctx: AppContext): void {
  const trusted = trustMainWindow(ctx.getWindow)

  // 命令在线程自己的目录里跑。输出不在这里返回，而是通过 terminal:data 事件实时推给界面
  handle(trusted, 'terminal:start', (sessionId: string, command: string) =>
    ctx.background.start(requireString(command, '命令'), ctx.runs.requireWorkspace(sessionId).workspace)
  )

  /** 某个任务到目前为止的全部输出：面板打开时把之前错过的补上 */
  handle(trusted, 'terminal:read', (taskId: number) => ctx.background.dump(Number(taskId)))

  handle(trusted, 'terminal:stop', (taskId: number) => ctx.background.stop(Number(taskId)))

  handle(trusted, 'terminal:tasks', () => ctx.background.list())

  /** 清掉已经结束的任务记录 */
  handle(trusted, 'terminal:clear', () => ctx.background.clearFinished())
}
