// 对话相关的 IPC：线程列表、历史、发送、停止、重试、重命名、删除、状态查询、审批
import type { LegacyThread } from '../../shared/types'
import type { SendOptions } from '../run-manager'
import type { AppContext } from '../context'
import { importLegacyThreads } from '../store'
import { handle, requireString, trustMainWindow } from './util'

export function registerChatIpc(ctx: AppContext): void {
  const trusted = trustMainWindow(ctx.getWindow)

  handle(trusted, 'chat:list', () => ctx.runs.threadInfos())

  handle(trusted, 'chat:messages', (sessionId: string) => ctx.store.messages(requireString(sessionId, '线程')))

  handle(trusted, 'chat:rename', (sessionId: string, title: string) => ctx.runs.rename(sessionId, requireString(title, '标题')))

  handle(trusted, 'chat:fork', (sessionId: string) => ctx.runs.fork(requireString(sessionId, '线程')))

  handle(trusted, 'chat:reset', (sessionId: string) => {
    ctx.runs.reset(requireString(sessionId, '线程'))
    return true
  })

  /** 把老版本存在浏览器里的会话搬进应用数据目录。返回新导入的条数 */
  handle(trusted, 'chat:import-legacy', (threads: LegacyThread[]) => importLegacyThreads(ctx.store, threads))

  // 设置阶段的错误（没 Key、不是 Git 仓库…）通过 reject 报给界面；跑起来之后的错误走事件
  handle(trusted, 'chat:send', async (sessionId: string, text: string, image?: string, options?: SendOptions) => {
    await ctx.runs.send(requireString(sessionId, '线程'), requireString(text, '消息'), image, options ?? {})
    return true
  })

  handle(trusted, 'chat:stop', (sessionId: string) => ctx.runs.stop(requireString(sessionId, '线程')))

  handle(trusted, 'chat:retry', async (sessionId: string) => {
    await ctx.runs.retry(requireString(sessionId, '线程'))
    return true
  })

  handle(trusted, 'chat:statuses', () => ctx.runs.states())

  handle(trusted, 'approval:respond', (sessionId: string, id: string, ok: boolean) =>
    ctx.runs.respondApproval(requireString(sessionId, '线程'), requireString(id, '审批'), Boolean(ok))
  )
}
