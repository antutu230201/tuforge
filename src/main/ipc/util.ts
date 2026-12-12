// IPC 注册的公共部分：统一的成功 / 失败返回，以及"只接受主窗口发来的调用"。
import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import type { Result } from '../../shared/types'

/** 只接受主窗口渲染进程发来的调用 */
export function trustMainWindow(getWindow: () => BrowserWindow | null): (event: IpcMainInvokeEvent) => boolean {
  return (event) => {
    const win = getWindow()
    return Boolean(win && !win.isDestroyed() && event.sender === win.webContents)
  }
}

/**
 * 注册一个 invoke 处理器。
 * - 只响应主窗口渲染进程的调用（webview 里的页面拿不到 preload，这里再拦一道）
 * - handler 抛出的错误变成 { ok: false, error }，界面拿到的就是干净的一句话
 */
export function handle<T>(
  isTrusted: (event: IpcMainInvokeEvent) => boolean,
  channel: string,
  fn: (...args: any[]) => T | Promise<T>
): void {
  ipcMain.handle(channel, async (event, ...args): Promise<Result<T>> => {
    if (!isTrusted(event)) return { ok: false, error: '来源不受信任的调用' }
    try {
      return { ok: true, data: await fn(...args) }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })
}

export const requireString = (value: unknown, name: string): string => {
  if (typeof value !== 'string' || !value) throw new Error(`${name}不能为空`)
  return value
}
