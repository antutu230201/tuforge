// 快速看一眼界面：启动 → 截图 → 列出控制台错误。用来在改完界面后马上确认没起不来。
// 用法：node scripts/peek.mjs [名字]
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { launchApp, closeApp, collectErrors, readJson, redact, projectRoot } from './lib/harness.mjs'
import { makeDemoWorkspace } from './lib/demo-workspace.mjs'

const name = process.argv[2] ?? 'peek'
const shots = join(projectRoot, 'screenshots')
mkdirSync(shots, { recursive: true })
const log = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts)
// 看门狗：应用卡住时脚本不能跟着一直挂
const watchdog = setTimeout(() => { log('看门狗：到时间了，强制结束'); process.exit(2) }, 80_000)

const workspace = makeDemoWorkspace()
let launched
try {
  launched = await launchApp({
    settings: { preset: 'mock', baseUrl: '', apiKey: '', model: 'mock', workspace, permissionMode: 'auto' },
    env: { TUFORGE_MOCK_DELAY: '12' }
  })
} catch (err) {
  log('启动失败:', err.message)
  process.exit(1)
}
const { app, page, dir, home } = launched
const errors = collectErrors(page)
// 渲染进程的输出都转发出来：启动阶段的报错经常不是 error 级别
page.on('console', (message) => process.stdout.write(`[renderer:${message.type()}] ${message.text()}\n`))
log('已启动。数据目录:', dir)
log('主目录:', home)

try {
  await page.waitForSelector('[data-testid="composer-input"]', { timeout: 25_000 })
  log('界面就绪')
  await page.waitForTimeout(700)
  await page.screenshot({ path: join(shots, `${name}.png`) })
  log('截图:', join(shots, `${name}.png`))
  log('线程数:', await page.locator('[data-testid="thread-item"]').count())
  log('正文:', (await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 200))
} catch (err) {
  log('界面没就绪:', err.message.split('\n')[0])
  try {
    await page.screenshot({ path: join(shots, `${name}-failed.png`) })
    log('页面内容:', (await page.locator('body').innerText().catch(() => '')).slice(0, 300))
  } catch { /* 截不出来就算了 */ }
  // 只查启动要用到的几个接口，并且只看通不通、不看内容（设置里可能有 Key）
  const report = await page.evaluate(async () => {
    const out = {}
    const bridge = window.tuforge
    if (!bridge) return { bridge: '不存在（preload 没有加载）' }
    for (const method of ['getSettings', 'listThreads', 'threadStates', 'costSummary', 'listAutomations']) {
      try {
        await Promise.race([bridge[method](), new Promise((_resolve, reject) => setTimeout(() => reject(new Error('8 秒没返回')), 8000))])
        out[method] = '通'
      } catch (error) {
        out[method] = `失败 ${error && error.message}`
      }
    }
    return out
  }).catch((error) => ({ evaluateFailed: error.message }))
  log('接口探测:', redact(report))
} finally {
  log('控制台错误:', errors.length ? '\n' + redact(errors.join('\n')) : '（无）')
  log('会话文件:', Object.keys(readJson(dir, 'sessions.json')?.sessions ?? {}).length, '个线程')
  // 关闭加个兜底：应用卡在退出流程时不让脚本挂着
  await closeApp(app)
  clearTimeout(watchdog)
  log('结束')
  process.exit(0)
}
