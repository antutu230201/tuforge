import { app, BrowserWindow, session, shell } from 'electron'
import { join } from 'node:path'
import { shutdown, registerAgentIpc } from './agent-service'
import type { AppContext } from './context'
import { autoUpdater } from 'electron-updater'
import { isLocalUrl } from '../shared/local-url'

let mainWindow: BrowserWindow | null = null
let ctx: AppContext | null = null

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 960,
    minHeight: 640,
    show: false,
    autoHideMenuBar: true,
    title: 'TuForge',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      // 内置浏览器面板用的 <webview>；下面 will-attach-webview 里限制了它只能打开本机地址
      webviewTag: true
    }
  })

  mainWindow = win
  win.on('ready-to-show', () => win.show())
  win.webContents.setWindowOpenHandler(({ url }) => {
    // 界面和预览页面里的新窗口请求一律不新开窗口；http(s) 链接交给系统浏览器
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  // 预览用的 webview 只能由我们自己的界面创建，并且一创建就带上安全设置
  win.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    delete webPreferences.preload
    webPreferences.nodeIntegration = false
    webPreferences.contextIsolation = true
    // 还没给地址（先建一个空白的）是允许的；之后的导航由 hardenPreviewSession 拦着
    if (params.src && !isLocalUrl(params.src)) event.preventDefault()
  })
  // 预览页面里的 target=_blank、window.open：不在应用里新开窗口，http(s) 的交给系统浏览器
  win.webContents.on('did-attach-webview', (_event, contents) => {
    contents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
      return { action: 'deny' }
    })
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

/**
 * 预览页面跑在独立的 session（partition "preview"）里：和应用自己的 cookie、存储完全隔开。
 * - 不给任何权限（摄像头、定位、通知…）
 * - 顶层页面只能是本机地址；页面里引用的子资源（字体、图片、脚本）不限制，否则很多开发服务器页面打不开
 */
function hardenPreviewSession(): void {
  const preview = session.fromPartition('preview')
  preview.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  preview.setPermissionCheckHandler(() => false)
  preview.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: details.resourceType === 'mainFrame' && !isLocalUrl(details.url) })
  })
}

app.whenReady().then(() => {
  hardenPreviewSession()
  // 语音输入要麦克风：只给我们自己的主窗口，预览页面走独立 session、仍然全拒
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback) => {
    callback(permission === 'media' && contents === mainWindow?.webContents)
  })
  ctx = registerAgentIpc(() => mainWindow)
  createWindow()
  if (app.isPackaged) autoUpdater.checkForUpdatesAndNotify().catch(() => {})
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

let cleanedUp = false
app.on('will-quit', (event) => {
  if (cleanedUp) return
  event.preventDefault()
  cleanedUp = true
  void shutdown(ctx).finally(() => app.quit())
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
