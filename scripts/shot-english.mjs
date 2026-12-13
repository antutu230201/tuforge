// 英文界面逐页截图：切到 English 后把主要页面各截一张，检查中文残留和英文溢出。
// 用法：npm run build && xvfb-run -a node scripts/shot-english.mjs
// 截图存 ~/workspace/tuforge-shots/（可用 TUFORGE_SHOTS_DIR 改），编号从 29 起。
// 离线演示模型的话术是模型内容、不随界面语言变，报告里会单独标出来。
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { openApp, closeApp, click, fill, press, type, input, log, waitStatus, gone } from './lib/ui.mjs'

const outDir = process.env.TUFORGE_SHOTS_DIR ?? join(homedir(), 'workspace', 'tuforge-shots')
mkdirSync(outDir, { recursive: true })

const ctx = await openApp('shot-english')
const { page } = ctx
let n = 28
const tid = (id) => page.locator(`[data-testid="${id}"]`).first()

/** 截一张，并把页面上还带中文的行打出来（语言选项「简体中文」本身除外） */
const shot = async (name) => {
  n++
  await page.waitForTimeout(450)
  const file = `${n}-英文-${name}.png`
  await page.screenshot({ path: join(outDir, file) })
  const text = await page.locator('body').innerText().catch(() => '')
  const cjk = text.split('\n').map((line) => line.trim())
    .filter((line) => /[一-鿿]/.test(line) && line !== '简体中文')
  log('截图', file, cjk.length ? `中文残留 ${cjk.length} 行：${cjk.slice(0, 3).join(' | ')}` : '无中文残留')
  return file
}

try {
  // 先在设置里切到英文（顺带截外观页）
  await click(page, tid('open-settings'))
  await click(page, tid('settings-tab-appearance'))
  await click(page, tid('language-en'))
  await page.waitForFunction(() => document.querySelector('[data-testid="settings-tab-model"]')?.textContent?.includes('Model'))
  await shot('设置外观')
  // 设置五页签
  await click(page, tid('settings-tab-model')); await shot('设置模型离线演示')
  await page.locator('[data-testid="settings-preset"]').selectOption('custom')
  await page.waitForTimeout(300)
  await shot('设置模型表单')
  await page.locator('[data-testid="settings-preset"]').selectOption('mock')
  await click(page, tid('settings-tab-project')); await shot('设置项目')
  await click(page, tid('settings-tab-worktree')); await shot('设置工作树')
  await click(page, tid('settings-tab-about')); await shot('设置数据与关于')
  await press(page, 'Escape')
  await gone(page, '.dialog-mask')

  // 聊天空状态 + 侧栏 + 输入框
  await shot('聊天空状态与侧栏')
  await click(page, input(page))
  await type(page, input(page), '/')
  await page.locator('.composer-menu').waitFor({ state: 'visible' })
  await shot('输入框斜杠命令下拉')
  await press(page, 'Escape')
  await fill(page, input(page), '')
  await click(page, tid('model-picker'))
  await page.locator('.model-menu').waitFor({ state: 'visible' })
  await shot('模型与推理强度下拉')
  await press(page, 'Escape')

  // 发一条英文消息跑离线演示：工具行、用量、状态都应是英文（模型回复本身是演示话术）
  await fill(page, input(page), 'The add function in math.js has a bug, fix it')
  await press(page, 'Enter')
  await waitStatus(page, 'Done', 60_000)
  await page.waitForTimeout(600)
  await shot('对话完成工具行与用量')

  // 右侧面板各一
  await click(page, tid('panel-review'))
  await page.locator('[data-testid="review-file"]').first().waitFor({ state: 'visible' })
  await shot('Review面板')
  await click(page, tid('panel-files'))
  await page.locator('[data-testid="tree-row"]').first().waitFor({ state: 'visible' })
  await click(page, page.locator('[data-testid="tree-row"][data-path="math.js"]'))
  await shot('文件面板')
  await click(page, tid('panel-terminal'))
  await fill(page, tid('terminal-input'), 'node index.js')
  await click(page, tid('terminal-run'))
  await page.waitForFunction(() => (document.querySelector('[data-testid="terminal-output"]')?.textContent ?? '').includes('3'))
  await shot('终端面板')
  await click(page, tid('panel-browser'))
  await shot('内置浏览器面板')
  await click(page, tid('panel-close'))

  // 定时任务：列表 + 新建表单
  await click(page, tid('open-automations'))
  await shot('定时任务列表')
  await click(page, tid('automation-new'))
  await page.locator('[data-testid="automation-form"]').waitFor({ state: 'visible' })
  await shot('定时任务新建表单')
  await click(page, tid('panel-close'))

  // 用量与花费
  await click(page, tid('open-cost'))
  await shot('用量与花费面板')
  await click(page, tid('panel-close'))

  // 命令菜单与快捷键说明
  await press(page, 'Control+K')
  await page.locator('[data-testid="command-input"]').waitFor({ state: 'visible' })
  await shot('命令菜单')
  await press(page, 'Escape')
  await press(page, 'Control+Slash')
  await page.locator('.shortcuts').waitFor({ state: 'visible' })
  await shot('快捷键说明')
  await press(page, 'Escape')

  // 审批卡：切到逐个审批，新任务发一条，等审批卡出来
  await click(page, tid('permission-mode'))
  await click(page, tid('new-thread'))
  await fill(page, input(page), 'The add function in math.js has a bug, fix it')
  await press(page, 'Enter')
  await page.locator('.approval').waitFor({ state: 'visible', timeout: 30_000 })
  await shot('审批卡')
  await click(page, page.locator('.approval .btn', { hasText: 'Reject' }).first())
  await waitStatus(page, 'Done', 60_000).catch(() => {})

  // 删除任务确认框（取消，不真删）
  await click(page, tid('thread-menu'))
  await click(page, page.locator('.thread-menu .menu-item', { hasText: 'Delete this task' }).first())
  await page.locator('.dialog-card').waitFor({ state: 'visible' })
  await shot('删除任务确认框')
  await click(page, page.locator('.dialog-footer .btn', { hasText: 'Cancel' }).first())

  // 侧栏收起
  await click(page, tid('toggle-sidebar'))
  await shot('侧栏收起')
  await click(page, tid('toggle-sidebar'))

  // 新手引导（英文）：预设改成非离线、清掉 onboarded 后刷新，引导会自己弹出来
  await click(page, tid('model-picker'))
  await click(page, page.locator('.model-menu .menu-item', { hasText: 'Custom (OpenAI-compatible)' }).first())
  await press(page, 'Escape')
  await page.evaluate(() => {
    const prefs = JSON.parse(localStorage.getItem('tuforge-prefs') ?? '{}')
    localStorage.setItem('tuforge-prefs', JSON.stringify({ ...prefs, language: 'en', onboarded: false }))
  })
  await page.reload()
  await page.locator('[data-testid="onboarding"]').waitFor({ state: 'visible', timeout: 30_000 })
  await shot('新手引导欢迎')
  await page.locator('[data-testid="onboard-next"]').click()
  await shot('新手引导选服务商')
  await page.locator('[data-testid="onboard-next"]').click()
  await shot('新手引导填Key')
  await page.locator('[data-testid="onboard-next"]').click()
  await shot('新手引导选文件夹')
} finally {
  await closeApp(ctx.app)
}
log(`共 ${n - 28} 张，存 ${outDir}`)
