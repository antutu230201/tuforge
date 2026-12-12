// 界面访问主进程能力的唯一入口。类型来自 preload 的定义：主进程接口变了，这里会先报错。
import type { TuForgeApi } from '../preload'

declare global {
  interface Window {
    tuforge: TuForgeApi
  }
}

export const api = (): TuForgeApi => window.tuforge

/** 把任何错误变成一句能显示的话 */
export const errorMessage = (err: unknown): string =>
  err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(err)
