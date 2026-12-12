// UI 自动化底座：用 playwright-core 驱动项目自带的 Electron（不下载浏览器）。
// 关键点：绝不读写用户电脑上真实的东西。所以每次启动都隔离两处——
//   1. 应用数据目录（--user-data-dir）：设置、对话记录、工作树
//   2. 用户主目录（USERPROFILE / HOME）：成本账本 ~/.tuforge、MCP 配置，还有 ~/.cc-switch、~/.claude、~/.codex 里的真实 Key
// 启动后各有一道安全闸，确认应用真的被隔开了，否则立刻退出。
import { _electron as electron } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

export const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

const samePath = (a, b) => resolve(a).toLowerCase() === resolve(b).toLowerCase()
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** 把输出里像密钥的东西打码，日志里永远不留真实 Key */
export function redact(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return text
    .replace(/("(?:apiKey|api_key|token|authorization)"\s*:\s*")[^"]*(")/gi, '$1***$2')
    .replace(/\b(sk|key|token)-[A-Za-z0-9_-]{12,}/g, '$1-***')
}

/** 启动应用。settings 会预先写进独立数据目录的 settings.json */
export async function launchApp({ settings, userDataDir, env = {} } = {}) {
  const dir = userDataDir ?? mkdtempSync(join(tmpdir(), 'tuforge-ui-'))
  const home = mkdtempSync(join(tmpdir(), 'tuforge-home-'))
  if (settings) {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'settings.json'), JSON.stringify(settings, null, 2))
  }
  // 主目录指到临时位置；HOMEDRIVE / HOMEPATH 去掉，免得有的程序拿它们拼出真实的主目录
  const isolated = {
    ...process.env,
    USERPROFILE: home,
    HOME: home,
    // 主目录隔离之后 git 找不到全局的用户名和邮箱，Review 里的提交会失败：给一个测试专用的身份
    GIT_AUTHOR_NAME: 'TuForge UI Test',
    GIT_AUTHOR_EMAIL: 'uitest@example.com',
    GIT_COMMITTER_NAME: 'TuForge UI Test',
    GIT_COMMITTER_EMAIL: 'uitest@example.com',
    ...env
  }
  delete isolated.HOMEDRIVE
  delete isolated.HOMEPATH

  let app
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${dir}`],
      cwd: projectRoot,
      env: isolated,
      timeout: 90_000
    })
    const page = await app.firstWindow({ timeout: 60_000 })
    await page.waitForLoadState('domcontentloaded')

    // 安全闸：确认应用真的把两处都切到了临时位置。
    // 主目录要看 Node 的 os.homedir()（账本、MCP 配置、导入配置都用它）；Electron 的 app.getPath('home') 走系统接口，不受环境变量影响
    const paths = await app.evaluate(({ app }) => ({
      userData: app.getPath('userData'),
      home: process.getBuiltinModule('node:os').homedir()
    }))
    if (!samePath(paths.userData, dir)) throw new Error(`userData 未被隔离：期望 ${dir}，实际 ${paths.userData}`)
    if (!samePath(paths.home, home)) throw new Error(`主目录未被隔离：期望 ${home}，实际 ${paths.home}`)
    return { app, page, dir, home }
  } catch (err) {
    if (app) await closeApp(app).catch(() => {})
    throw err
  }
}

/**
 * 关掉应用：和用户一样关窗口（会走"退出前先结束后台进程"的流程），等它自己退出；
 * 退不掉再强杀整棵进程树。自动化工具自带的 close() 和这段退出流程不合拍，会留下进程。
 */
export async function closeApp(app) {
  const pid = app.process().pid
  const alive = () => { try { process.kill(pid, 0); return true } catch { return false } }
  try {
    await Promise.race([
      app.evaluate(({ BrowserWindow }) => { for (const win of BrowserWindow.getAllWindows()) win.close() }),
      sleep(4000)
    ])
  } catch { /* 窗口已经没了 */ }
  const deadline = Date.now() + 10_000
  while (alive() && Date.now() < deadline) await sleep(200)
  if (alive()) {
    try {
      if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'pipe' })
      else process.kill(pid, 'SIGKILL')
    } catch { /* 已经退了 */ }
  }
}

/** 收集渲染进程的 console 错误与未捕获异常 */
export function collectErrors(page) {
  const errors = []
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`[console] ${m.text()}`) })
  page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`))
  return errors
}

/** 读取应用独立数据目录里的 json */
export function readJson(dir, name) {
  const f = join(dir, name)
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null
}
