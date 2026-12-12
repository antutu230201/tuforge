// 右侧面板：开关和快捷键、拖宽度、文件树、终端、内置浏览器、成本。
import { createServer } from 'node:http'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  assert, bodyText, click, drag, fill, gone, input, mathAdd, press, pressOn, readJson, runSection, see, send, shot, step, until,
  waitStatus
} from '../lib/ui.mjs'

const section = 'panels'
const respond = (_req, res) => {
  res.setHeader('content-type', 'text/html; charset=utf-8')
  res.end('<h1 id="title">TuForge 面板验证</h1><p>本地开发服务器</p>')
}
/** 内置浏览器只认常用端口上的开发服务器：挑一个现在空着的常用端口来跑测试用的页面 */
async function listenOnCommonPort() {
  for (const port of [5173, 3000, 5174, 4173, 8080, 8000]) {
    const server = createServer(respond)
    const ok = await new Promise((resolve) => {
      server.once('error', () => resolve(false))
      server.listen(port, () => resolve(true))
    })
    if (ok) return { server, port }
  }
  throw new Error('常用的开发服务器端口都被占用了，没法验证内置浏览器')
}

export default async function panels() {
  const { server, port } = await listenOnCommonPort()
  try {
    await runSection(section, '右侧面板', async (ctx) => {
      const { page } = ctx
      const panel = (name) => page.locator(`[data-testid="side-panel"][data-panel="${name}"]`)
      const openWith = async (key, name) => {
        await press(page, key)
        await panel(name).waitFor({ state: 'visible' })
      }
      /** 内置浏览器里的网页是独立的一个页面：按地址找到它 */
      const guest = async (part) => {
        const deadline = Date.now() + 20_000
        while (Date.now() < deadline) {
          const hit = ctx.app.context().pages().find((p) => p.url().includes(part))
          if (hit) return hit
          await new Promise((resolve) => setTimeout(resolve, 200))
        }
        throw new Error(`没找到加载了 ${part} 的网页`)
      }

      await step(ctx, '面板开关：四个快捷键各开各的面板，再按一次关闭；顶栏按钮和 Esc 也行', async () => {
        for (const [key, name] of [['Control+J', 'terminal'], ['Control+Shift+E', 'files'], ['Control+T', 'browser'], ['Control+Shift+G', 'review']]) {
          await openWith(key, name)
          assert.equal(await page.locator(`[data-testid="panel-${name}"]`).getAttribute('aria-pressed'), 'true', `${name} 的按钮亮起`)
          await press(page, key)
          await gone(page, '[data-testid="side-panel"]')
        }
        await click(page, page.locator('[data-testid="panel-terminal"]'))
        await panel('terminal').waitFor({ state: 'visible' })
        await press(page, 'Escape')
        await gone(page, '[data-testid="side-panel"]')
      })

      await step(ctx, '拖分隔条改面板宽度，宽度会记住', async () => {
        await openWith('Control+J', 'terminal')
        const width = () => panel('terminal').evaluate((el) => el.getBoundingClientRect().width)
        const before = await width()
        const bar = await page.locator('.panel-resizer').boundingBox()
        await drag(page, { x: bar.x + bar.width / 2, y: bar.y + 200 }, { x: bar.x - 110, y: bar.y + 200 })
        const after = await width()
        assert.ok(after > before + 60, `面板变宽了（${Math.round(before)} → ${Math.round(after)}）`)
        assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('tuforge-prefs')).panelWidth), Math.round(after), '宽度存下来了')
      })

      await step(ctx, '文件树：展开目录、点开预览、把 @路径 插进输入框、刷新看到新文件', async () => {
        await send(page, '你好')
        await openWith('Control+Shift+E', 'files')
        const rows = page.locator('[data-testid="tree-row"]')
        await rows.first().waitFor({ state: 'visible' })
        assert.ok(await rows.count() >= 4, `列出了文件（${await rows.count()} 行）`)
        const src = rows.filter({ hasText: /^src/ })
        const greet = rows.filter({ hasText: 'greet.js' })
        await greet.waitFor({ state: 'visible' })
        await click(page, src)
        await gone(page, '[data-testid="tree-row"][data-path="src/greet.js"]', 5000)
        await click(page, src)
        await greet.waitFor({ state: 'visible' })
        await click(page, rows.filter({ hasText: 'math.js' }))
        await until(page, () => /function add/.test(document.querySelector('[data-testid="file-preview"]')?.textContent ?? ''))
        await shot(page, 'panels-00-文件树')
        await click(page, page.locator('[data-testid="file-reference"]'))
        assert.match(await input(page).inputValue(), /@math\.js /, '引用按钮把 @路径 插进输入框')
        await fill(page, input(page), '')
        writeFileSync(join(ctx.workspace, 'notes.txt'), '新文件\n')
        await click(page, page.locator('[data-testid="files-refresh"]'))
        await rows.filter({ hasText: 'notes.txt' }).waitFor({ state: 'visible' })
      })

      await step(ctx, '终端：运行命令看输出和退出码、停止长命令、清掉已结束的任务', async () => {
        await openWith('Control+J', 'terminal')
        const cmd = page.locator('[data-testid="terminal-input"]')
        const task = page.locator('[data-testid="terminal-task"]')
        assert.equal(await page.locator('[data-testid="terminal-run"]').isDisabled(), true, '没填命令时不能运行')
        await fill(page, cmd, 'node -e "console.log(6*7)"')
        await click(page, page.locator('[data-testid="terminal-run"]'))
        await task.filter({ hasText: '退出码 0' }).waitFor({ state: 'visible', timeout: 15_000 })
        await until(page, () => /42/.test(document.querySelector('[data-testid="terminal-output"]')?.textContent ?? ''), undefined, 10_000)
        await fill(page, cmd, 'node -e "setTimeout(() => {}, 30000)"')
        await pressOn(page, cmd, 'Enter')
        await task.filter({ hasText: '运行中' }).waitFor({ state: 'visible' })
        await click(page, page.locator('[data-testid="terminal-stop"]').last())
        await until(page, () => ![...document.querySelectorAll('[data-testid="terminal-task"]')].some((el) => el.textContent.includes('运行中')), undefined, 15_000)
        assert.equal(await task.count(), 2)
        await shot(page, 'panels-01-终端')
        await click(page, page.locator('[data-testid="terminal-clear"]'))
        await gone(page, '[data-testid="terminal-task"]')
      })

      await step(ctx, '内置浏览器：起始页认出本机在跑的服务、点一下打开；也能自己输地址、刷新', async () => {
        await openWith('Control+T', 'browser')
        await see(page, 'browser-start')
        const candidate = page.locator('[data-testid="browser-candidate"]', { hasText: `localhost:${port}` })
        await candidate.waitFor({ state: 'visible', timeout: 10_000 })
        await shot(page, 'panels-02-浏览器起始页')
        await click(page, candidate.first())
        await gone(page, '[data-testid="browser-start"]')
        assert.match(await (await guest(`localhost:${port}`)).locator('#title').innerText(), /TuForge 面板验证/, '点候选地址就有页面')
        const address = page.locator('[data-testid="browser-address"]')
        await fill(page, address, `localhost:${port}/typed`)
        await pressOn(page, address, 'Enter')
        await (await guest(`localhost:${port}/typed`)).locator('#title').waitFor({ state: 'visible' })
        assert.equal(await address.inputValue(), `http://localhost:${port}/typed`, '少写协议会补上')
        await click(page, page.locator('[data-testid="browser-refresh"]'))
        await page.waitForTimeout(600)
        assert.equal(await page.locator('[data-testid="browser-error"]').count(), 0)
        await shot(page, 'panels-03-浏览器')
      })

      await step(ctx, 'Agent 启动开发服务器后自动打开预览；打不开的地址说清楚原因', async () => {
        // 这个端口让给演示模型起的开发服务器
        await new Promise((resolve) => server.close(resolve))
        await send(page, '启动开发服务器并预览页面')
        await panel('browser').waitFor({ state: 'visible', timeout: 20_000 })
        assert.match(await page.locator('[data-testid="browser-address"]').inputValue(), new RegExp(`localhost:${port}`))
        assert.match(await (await guest(`localhost:${port}`)).locator('h1').innerText(), /TuForge 预览/)
        await shot(page, 'panels-04-预览')
        await fill(page, page.locator('[data-testid="browser-address"]'), 'http://127.0.0.1:59998/')
        await pressOn(page, page.locator('[data-testid="browser-address"]'), 'Enter')
        await see(page, 'browser-error', 20_000)
        assert.match(await page.locator('[data-testid="browser-error"]').innerText(), /打不开这个地址/)
      })

      await step(ctx, '页面加载过之后，Agent 再打开另一个预览地址也要跳过去', async () => {
        await openWith('Control+T', 'browser')
        // 重开面板会回到上次的地址；先手动去别的路径，再让 Agent 打开预览
        await fill(page, page.locator('[data-testid="browser-address"]'), 'http://localhost:5173/old')
        await pressOn(page, page.locator('[data-testid="browser-address"]'), 'Enter')
        await (await guest('localhost:5173/old')).locator('h1').waitFor({ state: 'visible' })
        await send(page, '再预览一次页面')
        const landed = await until(page, () => /^http:\/\/localhost:5173\/?$/.test(document.querySelector('[data-testid="browser-address"]')?.value ?? ''), undefined, 20_000)
          .then(() => true, () => false)
        if (!landed) {
          const view = await page.locator('webview').evaluate((el) => ({ src: el.getAttribute('src'), url: el.getURL() })).catch((err) => String(err))
          const error = (await page.locator('[data-testid="browser-error"]').allInnerTexts()).join(' ｜ ')
          assert.fail(`Agent 再次打开预览之后没跳过去：地址栏=${await page.locator('[data-testid="browser-address"]').inputValue()}；网页=${JSON.stringify(view)}；出错提示=${error.replace(/\s+/g, ' ') || '无'}；过程=${(await page.evaluate(() => window.__browserDebug ?? [])).join(' → ')}`)
        }
        await page.locator('[data-testid="browser-error"]').waitFor({ state: 'detached', timeout: 10_000 })
        await shot(page, 'panels-05-再次预览')
      })

      await step(ctx, '成本面板：夜间折扣时段的说明、安装成本管家', async () => {
        await click(page, page.locator('[data-testid="open-cost"]'))
        await panel('cost').waitFor({ state: 'visible' })
        await see(page, 'cost-discount')
        assert.match(await panel('cost').innerText(), /22:00/)
        await shot(page, 'panels-05-成本')
        await click(page, page.locator('[data-testid="cost-install-mcp"]'))
        await page.locator('.toast-success').waitFor({ state: 'visible', timeout: 20_000 })
        // 离线演示没有价格：用量行如实写"未计价"
        assert.match(await page.locator('.usage-row').last().innerText(), /未计价/)
        assert.equal(mathAdd(ctx.workspace)(2, 3), -1, '这一轮只是启动了预览，没改 math.js')
      })
    }, { env: { TUFORGE_MOCK_PORT: String(port) } })
  } finally {
    if (server.listening) await new Promise((resolve) => server.close(resolve))
  }
}
