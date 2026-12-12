// 录 README 用的演示 GIF 和界面截图。
// 用离线演示模型走一遍：发任务 → Agent 自己读代码、改文件、跑验证 → 在 Review 里看改动 → 启动预览。
// 用法：npm run demo
// 输出：docs/demo.gif、docs/screenshot.png、docs/screenshot-light.png、docs/theme-*.png、docs/onboarding.png
// 和界面验证一样跑在隔离的环境里：不要 Key，除了本地预览服务器不联网，不读写你自己的 TuForge 数据。
import { copyFileSync, mkdirSync, mkdtempSync, renameSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  click, closeApp, gone, input, makeDemoWorkspace, openApp, press, projectRoot, see, setTheme, type, waitStatus
} from './lib/ui.mjs'

// gifenc 和 pngjs 都是 CommonJS 包，在 Node 里不能按命名导入，用 require 取
const requirePkg = createRequire(import.meta.url)
const { GIFEncoder, applyPalette, quantize } = requirePkg('gifenc')
const { PNG } = requirePkg('pngjs')

// 画面小一点、帧率低一点：GIF 才不至于太大（README 里的图最好控制在几 MB 以内）
const WIDTH = 1000
const HEIGHT = 640
const FPS = 6
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
/** 找一个当前空闲的端口，给演示里的预览服务器用 */
async function freePort() {
  const probe = createServer()
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const { port } = probe.address()
  await new Promise((resolve) => probe.close(resolve))
  return port
}
/** 隔段时间截一张，之后按固定的帧率挑着用：截得比播放快，画面就不会跳 */
async function record(page, run) {
  const frames = []
  let recording = true
  const loop = (async () => {
    while (recording) {
      try {
        frames.push({ at: Date.now(), png: await page.screenshot({ type: 'png' }) })
      } catch {
        // 应用已经关了：不录了。真正的原因由后面的流程报出来，别让这里抢先把进程带崩
        return
      }
      await sleep(25)
    }
  })()
  const started = Date.now()
  try {
    await run()
  } finally {
    recording = false
    await loop
  }
  return { frames, started }
}
/**
 * 把一帧 RGBA 像素缩到 targetWidth 宽（等比）。
 * setDeviceMetricsOverride 在有些机器上压不住物理像素（屏幕缩放 1.3625 时截出来是 1363×873），
 * 所以编码前自己缩一遍，GIF 尺寸才真的按 WIDTH 走。简单双线性，界面截图够用。
 */
function scaleFrame(data, width, height, targetWidth) {
  if (width <= targetWidth) return { data, width, height }
  const targetHeight = Math.round((height * targetWidth) / width)
  const out = new Uint8Array(targetWidth * targetHeight * 4)
  const xRatio = width / targetWidth
  const yRatio = height / targetHeight
  for (let y = 0; y < targetHeight; y++) {
    const srcY = Math.min(height - 1, (y + 0.5) * yRatio - 0.5)
    const y0 = Math.max(0, Math.floor(srcY))
    const y1 = Math.min(height - 1, y0 + 1)
    const fy = srcY - y0
    for (let x = 0; x < targetWidth; x++) {
      const srcX = Math.min(width - 1, (x + 0.5) * xRatio - 0.5)
      const x0 = Math.max(0, Math.floor(srcX))
      const x1 = Math.min(width - 1, x0 + 1)
      const fx = srcX - x0
      const at = (y * targetWidth + x) * 4
      for (let c = 0; c < 4; c++) {
        const top = data[(y0 * width + x0) * 4 + c] * (1 - fx) + data[(y0 * width + x1) * 4 + c] * fx
        const bottom = data[(y1 * width + x0) * 4 + c] * (1 - fx) + data[(y1 * width + x1) * 4 + c] * fx
        out[at + c] = Math.round(top * (1 - fy) + bottom * fy)
      }
    }
  }
  return { data: out, width: targetWidth, height: targetHeight }
}
function encodeGif({ frames, started }, file) {
  if (frames.length === 0) throw new Error('一帧都没录到')
  const gap = 1000 / FPS
  const count = Math.ceil((frames.at(-1).at - started) / gap)
  const first = PNG.sync.read(frames[0].png)
  const { width, height } = scaleFrame(first.data, first.width, first.height, WIDTH)
  const gif = GIFEncoder()
  // 画面没变的几格并进上一帧的停留时间：静止的时候不用一帧一帧地重复，GIF 小很多
  let written = 0
  let hold = null
  const flush = () => {
    if (!hold) return
    const png = PNG.sync.read(hold.png)
    const { data } = scaleFrame(png.data, png.width, png.height, WIDTH)
    const palette = quantize(data, 256, { format: 'rgb444', oneBitAlpha: true })
    gif.writeFrame(applyPalette(data, palette, 'rgb444'), width, height, { palette, delay: hold.delay, repeat: 0 })
    written += 1
  }
  let cursor = 0
  for (let i = 0; i < count; i++) {
    const until = started + (i + 1) * gap
    while (cursor + 1 < frames.length && frames[cursor + 1].at < until) cursor++
    const png = frames[cursor].png
    if (hold && hold.png.equals(png)) {
      hold.delay += gap
      continue
    }
    flush()
    hold = { png, delay: gap }
  }
  flush()
  gif.finish()
  writeFileSync(file, gif.bytes())
  return { width, height, frames: written, bytes: gif.bytes().length }
}
const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`

const docs = join(projectRoot, 'docs')
mkdirSync(docs, { recursive: true })
const log = (...parts) => console.log(...parts)

// 目录名显示在侧栏上，取个好认的
const made = makeDemoWorkspace()
const workspace = join(dirname(made), `demo-project-${Date.now().toString(36)}`)
renameSync(made, workspace)
const port = await freePort()
const { app, page } = await openApp('demo', { workspace, env: { TUFORGE_MOCK_DELAY: '24', TUFORGE_MOCK_PORT: String(port) } })
try {
  // 截图按这个尺寸出（不随屏幕缩放变大）
  const client = await page.context().newCDPSession(page)
  await client.send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: false })
  await app.evaluate(({ BrowserWindow }, [width, height]) => {
    for (const win of BrowserWindow.getAllWindows()) win.setContentSize(width, height + 40)
  }, [WIDTH, HEIGHT])
  await sleep(1200)

  // 应用只放行"脚本自己"的输入：点击、打字、按键都走底座里的函数
  const panel = (name) => page.locator(`[data-testid="side-panel"][data-panel="${name}"]`)
  const say = async (text) => {
    await click(page, input(page))
    await type(page, input(page), text)
    await sleep(500)
    await press(page, 'Enter')
  }
  const captured = await record(page, async () => {
    await sleep(1000)
    await say('math.js 里的 add 函数有 bug，修好它')
    await waitStatus(page, '已完成', 60_000)
    await sleep(2600)
    // 在 Review 里看它改了什么
    await press(page, 'Control+Shift+G')
    await sleep(3000)
    // 输入框里按 Esc 会被输入框自己吃掉（关菜单、拒绝审批用的）：关面板用同一个快捷键再按一次
    await press(page, 'Control+Shift+G')
    await gone(page, '[data-testid="side-panel"]')
    // 让它启动开发服务器并在内置浏览器里预览
    await say('启动开发服务器并预览页面')
    await panel('browser').waitFor({ state: 'visible', timeout: 40_000 })
    await sleep(4200)
  })
  const gif = encodeGif(captured, join(docs, 'demo.gif'))
  log(`docs/demo.gif  ${gif.width}×${gif.height}，${gif.frames} 帧，${mb(gif.bytes)}`)

  // 静态截图：按屏幕原始清晰度出
  await client.send('Emulation.clearDeviceMetricsOverride')
  await app.evaluate(({ BrowserWindow }) => {
    for (const win of BrowserWindow.getAllWindows()) win.setContentSize(1268, 760)
  })
  // 截图里只留 Review 面板：内置浏览器要是开着，先关掉
  if ((await panel('browser').count()) > 0) await press(page, 'Control+T')
  await press(page, 'Control+Shift+G')
  await panel('review').waitFor({ state: 'visible' })
  // 对话滚到底再截：停在中间时半截用户气泡贴着顶栏，首图看起来像透字
  await page.evaluate(() => {
    const scroller = document.querySelector('.chat-scroll')
    if (scroller) scroller.scrollTop = scroller.scrollHeight
  })
  await sleep(1200)
  for (const theme of ['dark', 'light', 'green', 'cyber', 'classic', 'aurora']) {
    await setTheme(page, theme)
    await sleep(600)
    const file = join(docs, `theme-${theme}.png`)
    await page.screenshot({ path: file })
    if (theme === 'dark') copyFileSync(file, join(docs, 'screenshot.png'))
    if (theme === 'light') copyFileSync(file, join(docs, 'screenshot-light.png'))
  }
  log('docs/screenshot.png、screenshot-light.png、theme-*.png 已更新')
} finally {
  await closeApp(app)
}

// 新手引导的截图：要一个全新的数据目录
{
  const fresh = await openApp('demo', { userDataDir: mkdtempSync(join(tmpdir(), 'tuforge-demo-')), settings: { preset: 'custom', baseUrl: '', apiKey: '', model: '', workspace: '' } })
  try {
    await see(fresh.page, 'onboarding')
    await sleep(800)
    await fresh.page.screenshot({ path: join(docs, 'onboarding.png') })
    log('docs/onboarding.png 已更新')
  } finally {
    await closeApp(fresh.app)
  }
}
process.exit(0)
