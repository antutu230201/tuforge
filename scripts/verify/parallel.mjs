// 并行派发、状态总览、任务模板、额度面板、快捷键自定义（离线演示模型驱动）。
import {
  assert, click, fill, input, press, runSection, see, shot, step, until, FIX_PROMPT
} from '../lib/ui.mjs'

const section = 'parallel'

export default async function parallel() {
  await runSection(section, '并行与效率工具', async (ctx) => {
    const { page } = ctx

    await step(ctx, '状态总览：汇总计数、点击过滤', async () => {
      await see(page, 'status-summary')
      await shot(page, 'parallel-01-状态总览')
      await click(page, page.locator('[data-testid="status-filter-done"]'))
      await until(page, () => document.querySelector('[data-testid="status-filter-done"]')?.classList.contains('status-chip-on'))
      await click(page, page.locator('[data-testid="status-filter-all"]'))
    })

    await step(ctx, '任务模板：内置填入、自定义保存与删除', async () => {
      await click(page, page.locator('[data-testid="templates-btn"]'))
      await see(page, 'template-fix-bug')
      await shot(page, 'parallel-02-任务模板')
      await click(page, page.locator('[data-testid="template-fix-bug"]'))
      assert.match(await input(page).inputValue(), /修一个 bug/)
      await click(page, page.locator('[data-testid="templates-btn"]'))
      await fill(page, page.locator('[data-testid="template-name"]'), '我的模板')
      await click(page, page.locator('[data-testid="template-save"]'))
      await until(page, () => document.body.textContent.includes('我的模板'))
      const del = page.locator('[data-testid^="template-delete-"]').first()
      await click(page, del)
      await until(page, () => !document.body.textContent.includes('我的模板'))
      await press(page, 'Escape')
    })

    await step(ctx, '并行派发：选两个模型、各自工作树、对比视图、合并一个', async () => {
      await fill(page, input(page), FIX_PROMPT)
      await click(page, page.locator('[data-testid="parallel-btn"]'))
      await see(page, 'parallel-model-mock')
      await shot(page, 'parallel-03-并行选模型')
      await click(page, page.locator('[data-testid="parallel-model-mock"]'))
      await click(page, page.locator('[data-testid="parallel-model-deepseek-v4.1-flash-1017"]'))
      await click(page, page.locator('[data-testid="parallel-dispatch"]'))
      await see(page, 'parallel-compare', 30_000)
      // 两个方案都跑完（离线演示真改各自工作树里的文件）
      await until(page, () => {
        const cards = [...document.querySelectorAll('[data-testid="parallel-card"]')]
        return cards.length === 2 && cards.every((c) => c.textContent.includes('已完成'))
      }, null, 90_000)
      await shot(page, 'parallel-04-并行对比')
      const merge = page.locator('[data-testid="parallel-merge"]').first()
      assert.equal(await merge.isEnabled(), true)
      await click(page, merge)
      await until(page, () => document.body.textContent.includes('已合并到'), null, 30_000)
      await shot(page, 'parallel-05-合并完成')
    })

    await step(ctx, '额度面板：改已用、超80%提醒、时间进度线', async () => {
      await click(page, page.locator('[data-testid="open-cost"]'))
      await see(page, 'quota-section')
      const used = page.locator('[data-testid="quota-used-bailian"]')
      await fill(page, used, '40000')
      await used.blur()
      await see(page, 'quota-warn-bailian')
      assert.equal(await page.locator('.quota-time-line').count() >= 1, true)
      await shot(page, 'parallel-06-额度面板')
    })

    await step(ctx, '快捷键自定义：改键、冲突拒绝、恢复默认', async () => {
      await press(page, 'Control+Comma')
      await click(page, page.locator('[data-testid="settings-tab-shortcuts"]'))
      await see(page, 'shortcuts-settings')
      await shot(page, 'parallel-07-快捷键设置')
      await click(page, page.locator('[data-testid="shortcut-change-new-thread"]'))
      await press(page, 'Control+Shift+N')
      await until(page, () => document.querySelector('[data-testid="shortcut-row-new-thread"]')?.textContent.includes('Ctrl+Shift+N'))
      // 冲突：改成 Ctrl+B（收起侧栏占用）应被拒绝
      await click(page, page.locator('[data-testid="shortcut-change-new-thread"]'))
      await press(page, 'Control+B')
      await until(page, () => document.body.textContent.includes('已被'))
      await shot(page, 'parallel-08-快捷键冲突')
      await click(page, page.locator('[data-testid="shortcut-reset-all"]'))
      await until(page, () => document.querySelector('[data-testid="shortcut-row-new-thread"]')?.textContent.includes('Ctrl+N'))
      await press(page, 'Escape')
    })
  })
}
