// 内置浏览器面板的 IPC：探测本机在跑的开发服务器
import { shell } from 'electron'
import type { AppContext } from '../context'
import { handle, trustMainWindow } from './util'

/** 常见的开发服务器端口 */
const COMMON_PORTS = [5173, 5174, 3000, 3001, 4173, 5000, 8000, 8080, 8081, 8888, 9000, 1420]

/** 逐个端口发一个请求，看有没有人在监听。拿到响应头就断开，不下载正文 */
async function probe(fetchImpl: typeof fetch, port: number): Promise<boolean> {
  try {
    const res = await fetchImpl(`http://localhost:${port}/`, { signal: AbortSignal.timeout(900) })
    void res.body?.cancel().catch(() => {})
    return res.status < 500
  } catch {
    return false
  }
}

export function registerBrowserIpc(ctx: AppContext): void {
  const trusted = trustMainWindow(ctx.getWindow)

  handle(trusted, 'browser:detect', async () => {
    const alive = await Promise.all(COMMON_PORTS.map((port) => probe(ctx.fetch, port)))
    return COMMON_PORTS.filter((_port, i) => alive[i]).map((port) => `http://localhost:${port}/`)
  })

  /** 预览页面里点了外部链接：交给系统浏览器打开。只放行 http/https */
  handle(trusted, 'browser:open-external', (url: string) => {
    if (!/^https?:\/\//i.test(url)) throw new Error('只允许打开 http / https 链接')
    void shell.openExternal(url)
    return true
  })
}
