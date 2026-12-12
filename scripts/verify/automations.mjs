// 定时任务：新建、校验、立即运行、编辑、启停、删除，以及 /schedule 命令。
import {
  assert, click, fill, gone, input, newThread, press, runSection, see, send, shot, step, threadCount, until
} from '../lib/ui.mjs'

const section = 'automations'

export default async function automations() {
  await runSection(section, '定时任务', async (ctx) => {
    const { page } = ctx
    const panel = page.locator('[data-testid="side-panel"][data-panel="automations"]')
    const item = page.locator('[data-testid="automation-item"]').first()
    const open = async () => {
      await click(page, page.locator('[data-testid="open-automations"]'))
      await panel.waitFor({ state: 'visible' })
    }
    const kind = (name) => page.locator(`[data-testid="automation-kind-${name}"]`)
    const save = () => click(page, page.locator('[data-testid="automation-save"]'))

    await step(ctx, '空列表；新建表单的校验提示（没填任务、间隔不合法）', async () => {
      await open()
      await see(page, 'automation-empty')
      await click(page, page.locator('[data-testid="automation-new"]'))
      await see(page, 'automation-form')
      await click(page, page.locator('[data-testid="automation-save"]'))
      assert.match(await page.locator('[data-testid="automation-error"]').innerText(), /请填写/)
      await fill(page, page.locator('[data-testid="automation-prompt"]'), '你好')
      await click(page, kind('interval'))
      await fill(page, page.locator('[data-testid="automation-minutes"]'), '0')
      assert.match(await page.locator('[data-testid="automation-preview"]').innerText(), /至少 1 分钟/)
      await click(page, page.locator('[data-testid="automation-save"]'))
      assert.match(await page.locator('[data-testid="automation-error"]').innerText(), /至少 1 分钟/)
      await fill(page, page.locator('[data-testid="automation-minutes"]'), '1')
      assert.match(await page.locator('[data-testid="automation-preview"]').innerText(), /每 1 分钟/)
    })

    await step(ctx, '创建"每隔 1 分钟、每次新开任务"，侧栏出现数量角标', async () => {
      await fill(page, page.locator('[data-testid="automation-name"]'), '问好')
      await click(page, page.locator('[data-testid="automation-target-new"]'))
      assert.equal(await page.locator('[data-testid="automation-isolation-worktree"]').getAttribute('aria-checked'), 'false')
      await shot(page, 'automations-00-新建')
      await save()
      await item.waitFor({ state: 'visible' })
      assert.equal(await item.getAttribute('data-enabled'), 'true')
      assert.match(await item.innerText(), /每 1 分钟[\s\S]*每次新开任务/)
      assert.equal(await page.locator('[data-testid="automation-count"]').innerText(), '1')
      await shot(page, 'automations-01-列表')
    }, { resetFirst: false })

    await step(ctx, '立即运行：新开一个任务跑起来，结束后留下结果和次数', async () => {
      await open()
      const before = await threadCount(page)
      await click(page, page.locator('[data-testid="automation-run"]'))
      await page.locator('.toast', { hasText: '已启动' }).waitFor({ state: 'visible' })
      await page.waitForFunction((n) => document.querySelectorAll('[data-testid="thread-item"]').length === n + 1, before)
      await see(page, 'automation-result', 40_000)
      assert.match(await item.innerText(), /共 1 次/)
      await shot(page, 'automations-02-运行结果')
    })

    await step(ctx, '编辑：改名、改成每天固定时间；启停开关', async () => {
      await open()
      await click(page, page.locator('[data-testid="automation-edit"]'))
      await see(page, 'automation-form')
      assert.equal(await page.locator('[data-testid="automation-prompt"]').inputValue(), '你好', '原来的内容填回去')
      await fill(page, page.locator('[data-testid="automation-name"]'), '每日问好')
      await click(page, kind('daily'))
      await fill(page, page.locator('[data-testid="automation-time"]'), '09:30')
      await save()
      await page.locator('[data-testid="automation-item"]', { hasText: '每日问好' }).waitFor({ state: 'visible' })
      assert.match(await item.innerText(), /每天 09:30/)
      assert.equal(await page.locator('[data-testid="automation-item"]').count(), 1, '还是同一条')
      await click(page, item.locator('[role="switch"]'))
      await until(page, () => document.querySelector('[data-testid="automation-item"]')?.getAttribute('data-enabled') === 'false')
      assert.match(await item.innerText(), /已关闭/)
      await click(page, item.locator('[role="switch"]'))
      await until(page, () => document.querySelector('[data-testid="automation-item"]')?.getAttribute('data-enabled') === 'true')
    })

    await step(ctx, '删除：先取消，再确认；删完回到空列表', async () => {
      await open()
      const ask = page.locator('.dialog-card', { hasText: '删除定时任务' })
      await click(page, page.locator('[data-testid="automation-remove"]'))
      await ask.waitFor({ state: 'visible' })
      await click(page, ask.locator('.btn', { hasText: '取消' }))
      assert.equal(await page.locator('[data-testid="automation-item"]').count(), 1, '取消后还在')
      await click(page, page.locator('[data-testid="automation-remove"]'))
      await ask.waitFor({ state: 'visible' })
      await click(page, ask.locator('.btn-danger'))
      await see(page, 'automation-empty')
      await gone(page, '[data-testid="automation-count"]', 10_000)
    })

    await step(ctx, '唤醒已有任务；/schedule 命令带着内容打开表单', async () => {
      await newThread(page)
      await send(page, '你好')
      await fill(page, input(page), '/schedule 每天早上看看测试')
      await press(page, 'Enter')
      await see(page, 'automation-form')
      assert.equal(await page.locator('[data-testid="automation-prompt"]').inputValue(), '每天早上看看测试', '/schedule 后面的话预填进来')
      assert.equal(await page.locator('[data-testid="automation-target-new"]').getAttribute('aria-checked'), 'true', '新建的默认每次新开任务')
      await click(page, page.locator('[data-testid="automation-target-this"]'))
      await click(page, kind('weekly'))
      await page.locator('[data-testid="automation-weekday"]').selectOption('5')
      await shot(page, 'automations-03-schedule命令')
      await click(page, kind('once'))
      await see(page, 'automation-once')
      await save()
      await item.waitFor({ state: 'visible' })
      assert.match(await item.innerText(), /唤醒已有任务/)
    })
  })
}
