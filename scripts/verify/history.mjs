// 重启后恢复：任务列表、上次没跑完的任务、历史记录、模型输出里的 HTML 只当文字。
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  assert, click, closeApp, consoleClean, FIX_PROMPT, input, log, newThread, openApp, readJson, see, send, shot, step, until, waitStatus
} from '../lib/ui.mjs'

const section = 'history'

export default async function history() {
  log(`\n━━━ ${section} 重启后恢复 ━━━`)
  const dir = mkdtempSync(join(tmpdir(), 'tuforge-ui-'))
  let ctx = await openApp(section, { userDataDir: dir })
  try {
    await send(ctx.page, FIX_PROMPT)
    await newThread(ctx.page)
    await send(ctx.page, '你好')
  } catch (err) {
    log(`  ✗ 第一次启动的准备步骤出错：${err.message.split('\n')[0]}`)
  } finally {
    await consoleClean(ctx)
    await closeApp(ctx.app)
  }

  // 往第一个任务里塞一条夹带 HTML 的回复，再把它的状态改成"运行中"（模拟应用被强关时任务还在跑）
  const file = join(dir, 'sessions.json')
  const data = JSON.parse(readFileSync(file, 'utf8'))
  const first = data.sessions[Object.keys(data.sessions)[0]]
  first.messages.push(
    { role: 'user', content: '给我看一段 HTML' },
    { role: 'assistant', content: '看这个：\n\n<img src=x onerror="window.__xss = 1">\n\n<script>window.__xss = 2<\/script>\n\n还有 **正常的加粗** 和 `代码`。' }
  )
  first.meta.state = { status: 'running', startedAt: Date.now() - 5000 }
  writeFileSync(file, JSON.stringify(data))

  ctx = await openApp(section, { userDataDir: dir })
  const { page } = ctx
  try {
    await step(ctx, '任务列表恢复：两个任务、标题、顺序', async () => {
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="thread-item"]').length === 2)
      const titles = (await page.locator('.thread-title').allInnerTexts()).map((t) => t.trim())
      assert.deepEqual(titles, ['你好', 'math.js 里的 add 函数有 bug，修好它'])
      await shot(page, 'history-00-任务列表')
    })

    await step(ctx, '上次没跑完的任务标成阻塞，并说明原因', async () => {
      const item = page.locator('[data-testid="thread-item"]').last()
      assert.equal(await item.getAttribute('data-status'), 'blocked')
      await click(page, item)
      await waitStatus(page, '应用退出时这个任务没有跑完')
      await see(page, 'retry-btn')
      await shot(page, 'history-01-中断恢复')
    })

    await step(ctx, '历史恢复：用户消息、回复、工具行、计划卡', async () => {
      assert.ok(await page.locator('.msg-user').count() >= 2, '用户消息')
      assert.ok(await page.locator('.msg-assistant .md').count() >= 2, '助手回复')
      assert.ok(await page.locator('.tool-row.tool-ok').count() >= 4, '完成的工具行')
      assert.equal(await page.locator('.plan-card').count(), 1, '计划卡')
      await shot(page, 'history-02-历史恢复')
    })

    await step(ctx, '模型输出里的 HTML 只当文字显示，不会执行', async () => {
      assert.equal(await page.locator('.md script, .md [onerror]').count(), 0, '没有脚本和事件属性')
      assert.equal(await page.evaluate(() => window.__xss), undefined, '脚本没有被执行')
      assert.match(await page.locator('.md').last().innerHTML(), /&lt;img|&lt;script/, '标签以文字形式显示')
      assert.match(await page.locator('.md').last().innerText(), /正常的加粗/)
      await shot(page, 'history-03-HTML当文字')
    })

    await step(ctx, '重试：阻塞的任务重新跑一遍', async () => {
      await click(page, page.locator('[data-testid="retry-btn"]'))
      await waitStatus(page, '运行中')
      await waitStatus(page, '已完成')
      assert.doesNotMatch(await page.locator('[data-testid="thread-status"]').innerText(), /没有跑完/)
      assert.equal(await page.locator('[data-testid="retry-btn"]').count(), 0, '重试按钮消失')
    })

    await step(ctx, '启动时的设置还在：离线演示、自动执行', async () => {
      const settings = readJson(dir, 'settings.json')
      assert.equal(settings.preset, 'mock')
      assert.equal(settings.permissionMode, 'auto')
      await until(page, () => document.querySelectorAll('[data-testid="thread-item"]').length === 2)
    })
  } finally {
    await consoleClean(ctx)
    await closeApp(ctx.app)
  }
}
