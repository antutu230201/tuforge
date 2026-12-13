// 逐页逐按钮验证的入口。每一步 = 一个动作 + 一条断言 + 一张截图，结果写 screenshots/ui-verify-report.json。
// 用法：node scripts/ui-verify.mjs [模块名…]   不写就全部跑
// 每个模块都在全新的隔离环境里启动应用（见 lib/harness.mjs），互相不影响。
import { finish, log } from './lib/ui.mjs'

const SECTIONS = ['chat', 'history', 'settings', 'panels', 'automations', 'review', 'worktree', 'parallel']
const names = process.argv.slice(2).filter((name) => SECTIONS.includes(name))
const wanted = names.length ? names : SECTIONS

for (const name of wanted) {
  // 每个模块一个看门狗：卡住了就结束，不让脚本一直挂着
  const watchdog = setTimeout(() => { log(`看门狗：模块 ${name} 超时，强制结束`); process.exit(2) }, 6 * 60_000)
  try {
    const module = await import(`./verify/${name}.mjs`)
    await module.default()
  } catch (err) {
    log(`✗ [${name}] 模块加载或执行出错：${String(err.message).split('\n')[0]}`)
  }
  clearTimeout(watchdog)
}

process.exit(finish(wanted))
