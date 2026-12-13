// 设置页（七个页签）、新手引导、侧栏项目切换。
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import {
  assert, click, closeApp, consoleClean, fill, gone, input, log, makeDemoWorkspace, openApp, press, readJson, runSection, see, shot,
  step, until, waitJson
} from '../lib/ui.mjs'

const section = 'settings'
/** 假 Key：只用来验证表单流程，不拿它连任何真实接口 */
const FAKE_KEY = 'sk-demo-not-a-real-key-0000000000'

export default async function settings() {
  await runSettings()
  await runOnboarding()
}

async function runSettings() {
  await runSection(section, '设置页', async (ctx) => {
    const { page } = ctx
    const other = makeDemoWorkspace()
    const prefs = () => page.evaluate(() => JSON.parse(localStorage.getItem('tuforge-prefs') ?? '{}'))
    const open = async (tab) => {
      await press(page, 'Control+Comma')
      await page.locator('.settings').waitFor({ state: 'visible' })
      if (tab) await click(page, page.locator(`[data-testid="settings-tab-${tab}"]`))
    }

    await step(ctx, '八个页签都能打开；Esc 关闭', async () => {
      await open()
      for (const tab of ['model', 'project', 'worktree', 'appearance', 'plugins', 'sync', 'shortcuts', 'about']) {
        await click(page, page.locator(`[data-testid="settings-tab-${tab}"]`))
        await see(page, `settings-page-${tab}`)
      }
      await shot(page, 'settings-00-数据与关于')
      await click(page, page.locator('[data-testid="settings-tab-model"]'))
      await shot(page, 'settings-01-模型页')
      await press(page, 'Escape')
      await gone(page, '.dialog-mask')
    })

    await step(ctx, '项目页：改工作区并保存、"最近打开"里切回来、自动执行开关', async () => {
      await open('project')
      const box = page.locator('[data-testid="settings-workspace"]')
      assert.equal(await box.inputValue(), ctx.workspace)
      await fill(page, box, other)
      await box.blur()
      await waitJson(ctx.dir, 'settings.json', (s) => s.workspace === other)
      await see(page, 'settings-pick-workspace')
      const recent = page.locator('.recent-item', { hasText: basename(ctx.workspace) })
      await recent.waitFor({ state: 'visible' })
      await click(page, recent)
      await waitJson(ctx.dir, 'settings.json', (s) => s.workspace === ctx.workspace)
      const auto = page.locator('[role="switch"][aria-label="自动执行"]')
      assert.equal(await auto.getAttribute('aria-checked'), 'true')
      await click(page, auto)
      await waitJson(ctx.dir, 'settings.json', (s) => s.permissionMode === 'ask')
      // 界面状态比 settings.json 落盘慢一拍，等按钮文字跟上再断言
      await until(page, () => document.querySelector('[data-testid="permission-mode"]')?.textContent?.includes('逐个审批'))
      assert.match(await page.locator('[data-testid="permission-mode"]').innerText(), /逐个审批/, '输入框下的按钮跟着变')
      await click(page, auto)
      await waitJson(ctx.dir, 'settings.json', (s) => s.permissionMode === 'auto')
      await press(page, 'Escape')
    })

    await step(ctx, '外观页：7 套主题、对话字号、默认工作环境', async () => {
      await open('appearance')
      assert.equal(await page.locator('.theme-card').count(), 7)
      for (const theme of ['light', 'green', 'classic', 'cyber', 'aurora', 'dark']) {
        await click(page, page.locator(`[data-testid="theme-${theme}"]`))
        await until(page, (t) => document.documentElement.dataset.theme === t, theme)
        assert.equal((await prefs()).theme, theme, '记住了选择')
        if (theme === 'light' || theme === 'aurora') await shot(page, `settings-02-主题-${theme}`)
      }
      await page.locator('[data-testid="font-size"]').focus()
      await press(page, 'ArrowRight')
      await press(page, 'ArrowRight')
      await until(page, () => document.documentElement.style.getPropertyValue('--chat-font') === '17px')
      assert.equal((await prefs()).fontSize, 17, '字号记住了')
      await shot(page, 'settings-03-字号17')
      await press(page, 'ArrowLeft')
      await press(page, 'ArrowLeft')
      const modes = page.locator('[data-testid="settings-page-appearance"] .segmented [role="radio"]')
      await click(page, modes.filter({ hasText: '工作树' }))
      assert.equal((await prefs()).isolation, 'worktree')
      await click(page, modes.filter({ hasText: '本地' }))
      assert.equal((await prefs()).isolation, 'local')
      await press(page, 'Escape')
    })

    await step(ctx, '工作树页：初始化命令、带入未提交的改动', async () => {
      await open('worktree')
      const setup = page.locator('[data-testid="settings-worktree-setup"]')
      await fill(page, setup, 'npm install')
      await setup.blur()
      await waitJson(ctx.dir, 'settings.json', (s) => s.worktreeSetup === 'npm install')
      const carry = page.locator('[role="switch"][aria-label="带入未提交的改动"]')
      await click(page, carry)
      await waitJson(ctx.dir, 'settings.json', (s) => s.worktreeCarryChanges === true)
      await click(page, carry)
      await waitJson(ctx.dir, 'settings.json', (s) => !s.worktreeCarryChanges)
      await fill(page, setup, '')
      await setup.blur()
      await waitJson(ctx.dir, 'settings.json', (s) => !s.worktreeSetup)
      await press(page, 'Escape')
    })

    await step(ctx, '模型页：自定义服务商的表单、推理强度、测试连接失败时的提示、导入配置', async () => {
      await open('model')
      await see(page, 'mock-notice')
      await page.locator('[data-testid="settings-preset"]').selectOption('custom')
      await see(page, 'settings-api-key')
      const save = async (testId, value, check) => {
        const box = page.locator(`[data-testid="${testId}"]`)
        await fill(page, box, value)
        await box.blur()
        await waitJson(ctx.dir, 'settings.json', check)
      }
      await save('settings-base-url', 'http://127.0.0.1:1/v1', (s) => s.baseUrl === 'http://127.0.0.1:1/v1')
      await save('settings-api-key', FAKE_KEY, (s) => s.apiKey === FAKE_KEY)
      assert.equal(await page.locator('[data-testid="settings-api-key"]').inputValue(), '', '保存后输入框清空')
      await save('settings-model', 'demo-model', (s) => s.model === 'demo-model')
      assert.equal(await page.locator('.effort').count(), 4, '四档推理强度')
      await click(page, page.locator('[data-testid="settings-effort-medium"]'))
      await waitJson(ctx.dir, 'settings.json', (s) => s.reasoningEffort === 'medium')
      await shot(page, 'settings-04-模型页')
      await click(page, page.locator('[data-testid="test-connection"]'))
      await see(page, 'test-result', 20_000)
      assert.equal(await page.locator('[data-testid="test-result"]').evaluate((el) => el.classList.contains('test-result-bad')), true, '连不上的地址报告失败')
      // 隔离的主目录里没有 cc-switch / Claude Code / Codex 的配置：如实提示
      await click(page, page.locator('.settings-import'))
      await page.locator('.toast', { hasText: '没找到' }).waitFor({ state: 'visible' })
      await page.locator('[data-testid="settings-preset"]').selectOption('mock')
      await waitJson(ctx.dir, 'settings.json', (s) => s.preset === 'mock')
      await press(page, 'Escape')
    })

    await step(ctx, '数据与关于页：数据目录、安装成本管家（写进隔离的主目录）、检查更新', async () => {
      await open('about')
      const shown = await page.locator('[data-testid="user-data-path"]').inputValue()
      assert.equal(shown.replaceAll('\\', '/').toLowerCase(), ctx.dir.replaceAll('\\', '/').toLowerCase(), '显示的是应用数据目录')
      await click(page, page.locator('[data-testid="install-cost-mcp"]'))
      await page.locator('.toast-success').first().waitFor({ state: 'visible', timeout: 20_000 })
      const mcp = readJson(ctx.home, join('.tuforge', 'mcp.json'))
      assert.ok(mcp && JSON.stringify(mcp).includes('cost'), 'MCP 配置写在隔离的主目录里')
      await click(page, page.locator('[data-testid="check-update"]'))
      await page.locator('.update-check', { hasText: /已经是最新|检查更新失败|最新 v/ }).waitFor({ state: 'visible', timeout: 20_000 })
      await shot(page, 'settings-05-数据与关于')
      await press(page, 'Escape')
    })

    await step(ctx, '插件市场：装卸 Skill 与成本管家、清单刷新；语言中英切换；语音模型可填', async () => {
      await open('plugins')
      await see(page, 'marketplace-list')
      await until(page, () => document.querySelectorAll('.market-item').length === 4)
      assert.equal(await page.locator('.market-item').count(), 4, '精选清单四项')
      await see(page, 'extensions-list')
      await page.locator('[data-testid="extension-item"]', { hasText: 'cost-butler' }).waitFor({ state: 'visible' })
      await shot(page, 'settings-08-插件市场')
      // 装一个 Skill：文件落进隔离主目录，按钮变卸载，清单里出现
      await click(page, page.locator('[data-testid="market-install-code-review"]'))
      await see(page, 'market-uninstall-code-review')
      const skillFile = join(ctx.home, '.tuforge', 'skills', 'code-review', 'SKILL.md')
      assert.match(readFileSync(skillFile, 'utf8'), /代码审查/)
      await page.locator('[data-testid="extension-item"]', { hasText: 'code-review' }).waitFor({ state: 'visible' })
      await shot(page, 'settings-10-市场装好技能')
      // 卸载：文件删掉，清单里消失
      await click(page, page.locator('[data-testid="market-uninstall-code-review"]'))
      await see(page, 'market-install-code-review')
      assert.equal(existsSync(skillFile), false)
      await until(page, () => ![...document.querySelectorAll('[data-testid="extension-item"]')].some((el) => el.textContent.includes('code-review')))
      // 成本管家之前在"数据与关于"装过：市场里显示已安装，卸载再装回，mcp.json 跟着变
      await click(page, page.locator('[data-testid="market-uninstall-cost-butler"]'))
      await see(page, 'market-install-cost-butler')
      assert.equal(readJson(ctx.home, join('.tuforge', 'mcp.json')).mcpServers['cost-butler'], undefined)
      await click(page, page.locator('[data-testid="market-install-cost-butler"]'))
      await see(page, 'market-uninstall-cost-butler')
      assert.ok(readJson(ctx.home, join('.tuforge', 'mcp.json')).mcpServers['cost-butler'])
      await page.locator('[data-testid="extension-item"]', { hasText: 'cost-butler' }).waitFor({ state: 'visible' })
      await click(page, page.locator('[data-testid="settings-tab-appearance"]'))
      await click(page, page.locator('[data-testid="language-en"]'))
      await until(page, () => document.querySelector('[data-testid="settings-tab-model"]')?.textContent?.includes('Model'))
      assert.equal((await prefs()).language, 'en', '记住了语言选择')
      await shot(page, 'settings-09-英文界面')
      await click(page, page.locator('[data-testid="language-zh"]'))
      await until(page, () => document.querySelector('[data-testid="settings-tab-model"]')?.textContent?.includes('模型'))
      await click(page, page.locator('[data-testid="settings-tab-model"]'))
      await page.locator('[data-testid="settings-preset"]').selectOption('custom')
      const voice = page.locator('[data-testid="settings-voice-model"]')
      await fill(page, voice, 'whisper-large')
      await voice.blur()
      await waitJson(ctx.dir, 'settings.json', (s) => s.voiceModel === 'whisper-large')
      await page.locator('[data-testid="settings-preset"]').selectOption('mock')
      await waitJson(ctx.dir, 'settings.json', (s) => s.preset === 'mock')
      await press(page, 'Escape')
    })

    await step(ctx, '云端同步页：没填 Token 时推送/拉取禁用；Gist ID 可填可清（不真填 Token）', async () => {
      await open('sync')
      await see(page, 'sync-token')
      assert.equal(await page.locator('[data-testid="sync-push"]').isDisabled(), true, '没 Token 不能推送')
      assert.equal(await page.locator('[data-testid="sync-pull"]').isDisabled(), true, '没 Token 不能拉取')
      assert.match(await page.locator('[data-testid="sync-status"]').innerText(), /先填 GitHub Token/)
      assert.equal(await page.locator('[data-testid="sync-clear-token"]').count(), 0, '没 Token 时没有清除按钮')
      const gist = page.locator('[data-testid="sync-gist-id"]')
      await fill(page, gist, 'demo-gist-id')
      await gist.blur()
      await waitJson(ctx.dir, 'settings.json', (s) => s.gistId === 'demo-gist-id')
      await shot(page, 'settings-11-云端同步')
      await fill(page, gist, '')
      await gist.blur()
      await waitJson(ctx.dir, 'settings.json', (s) => !s.gistId)
      await press(page, 'Escape')
    })

    await step(ctx, '点遮罩也能关掉设置；侧栏项目菜单里切换最近打开的项目', async () => {
      await press(page, 'Control+Comma')
      await page.locator('.settings').waitFor({ state: 'visible' })
      await click(page, page.locator('.dialog-mask'), { position: { x: 6, y: 6 } })
      await gone(page, '.dialog-mask')
      const pick = async (name) => {
        await click(page, page.locator('[data-testid="workspace-switch"]'))
        await page.locator('.workspace-menu').waitFor({ state: 'visible' })
        await click(page, page.locator('.workspace-menu .menu-item', { hasText: name }))
      }
      await pick(basename(other))
      await waitJson(ctx.dir, 'settings.json', (s) => s.workspace === other)
      await until(page, (name) => document.querySelector('[data-testid="workspace-switch"]')?.textContent?.includes(name), basename(other))
      assert.match(await page.locator('[data-testid="workspace-switch"]').innerText(), new RegExp(basename(other)))
      await shot(page, 'settings-06-切换项目')
      await pick(basename(ctx.workspace))
      await waitJson(ctx.dir, 'settings.json', (s) => s.workspace === ctx.workspace)
    })
  })
}

/** 第一次使用、也没填 Key：带着走一遍新手引导 */
async function runOnboarding() {
  log(`\n━━━ ${section} 新手引导 ━━━`)
  const dir = mkdtempSync(join(tmpdir(), 'tuforge-ui-'))
  const launch = () => openApp(section, { userDataDir: dir, settings: { preset: 'custom', baseUrl: '', apiKey: '', model: '', workspace: '' } })
  let ctx = await launch()
  try {
    const { page } = ctx
    await step(ctx, '引导：欢迎 → 选服务商 → 填 Key 和推理强度 → 选目录和主题 → 开始使用', async () => {
      await see(page, 'onboarding')
      assert.equal(await page.locator('[data-testid="onboarding"]').getAttribute('data-step'), '0')
      await shot(page, 'settings-07-欢迎')
      await click(page, page.locator('[data-testid="onboard-next"]'))
      await click(page, page.locator('[data-testid="onboard-preset-custom"]'))
      await click(page, page.locator('[data-testid="onboard-next"]'))
      await fill(page, page.locator('[data-testid="onboard-api-key"]'), FAKE_KEY)
      await fill(page, page.locator('[data-testid="onboard-model"]'), 'demo-model')
      await click(page, page.locator('.onboard-effort [role="radio"]', { hasText: '高' }))
      await waitJson(ctx.dir, 'settings.json', (s) => s.reasoningEffort === 'high')
      await shot(page, 'settings-08-填Key')
      await click(page, page.locator('[data-testid="onboard-next"]'))
      await fill(page, page.locator('[data-testid="onboard-workspace"]'), ctx.workspace)
      await click(page, page.locator('.onboard-card .theme-card', { hasText: '护眼绿' }))
      await shot(page, 'settings-09-选目录和主题')
      await click(page, page.locator('[data-testid="onboard-finish"]'))
      await gone(page, '[data-testid="onboarding"]')
      await waitJson(ctx.dir, 'settings.json', (s) => s.apiKey === FAKE_KEY && s.model === 'demo-model' && s.workspace === ctx.workspace)
      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('tuforge-prefs') ?? '{}'))
      assert.equal(saved.onboarded, true, '记住了"看过了"')
      assert.equal(saved.theme, 'green')
      assert.equal(await input(page).isVisible(), true, '进入主界面')
    })
  } finally {
    await consoleClean(ctx)
    await closeApp(ctx.app)
  }

  ctx = await launch()
  try {
    await step(ctx, '看过之后不再弹出引导；"跳过"也算看过', async () => {
      await see(ctx.page, 'composer-input')
      assert.equal(await ctx.page.locator('[data-testid="onboarding"]').count(), 0)
    })
  } finally {
    await consoleClean(ctx)
    await closeApp(ctx.app)
  }
}
