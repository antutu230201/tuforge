// 插件市场 + 云端同步两页的逐按钮截图：每个按钮点完截一张。
// 用法：npm run build && SHOT_DIR=~/workspace/tuforge-shots xvfb-run -a node scripts/shot-market-sync.mjs
// 隔离环境启动（见 lib/harness.mjs），不碰真实主目录；同步页不填任何 Token。
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { openApp, closeApp, click, press, shots, log } from './lib/ui.mjs'

const dir = process.env.SHOT_DIR ?? shots
mkdirSync(dir, { recursive: true })
let n = 54
const ctx = await openApp('shot-market-sync')
const { page } = ctx
const shot = async (name) => {
  n++
  await page.waitForTimeout(450)
  await page.screenshot({ path: join(dir, `${n}-${name}.png`) })
  log('截图', `${n}-${name}`)
}
const tid = (id) => page.locator(`[data-testid="${id}"]`).first()

try {
  await click(page, tid('open-settings'))
  await click(page, tid('settings-tab-plugins'))
  await tid('marketplace-list').waitFor({ state: 'visible' })
  await shot('插件市场-未安装')
  await click(page, tid('market-install-code-review'))
  await tid('market-uninstall-code-review').waitFor({ state: 'visible' })
  await shot('插件市场-装好代码审查')
  await click(page, tid('market-install-cost-butler'))
  await click(page, tid('market-install-write-tests'))
  await click(page, tid('market-install-docs-writing'))
  await tid('market-uninstall-docs-writing').waitFor({ state: 'visible' })
  await shot('插件市场-全部装好')
  await click(page, tid('market-uninstall-docs-writing'))
  await tid('market-install-docs-writing').waitFor({ state: 'visible' })
  await shot('插件市场-卸载写文档后')
  await click(page, tid('extensions-refresh'))
  await shot('插件市场-刷新清单后')
  await click(page, tid('settings-tab-sync'))
  await tid('sync-push').waitFor({ state: 'visible' })
  await shot('云端同步-未填Token')
  // 英文版两页再各截一张，查换行
  await click(page, tid('settings-tab-appearance'))
  await click(page, tid('language-en'))
  await click(page, tid('settings-tab-plugins'))
  await shot('英文-插件市场')
  await click(page, tid('settings-tab-sync'))
  await shot('英文-云端同步')
  await press(page, 'Escape')
} finally {
  await closeApp(ctx.app)
}
log(`共 ${n - 54} 张`)
