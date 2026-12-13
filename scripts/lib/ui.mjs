// 界面验证共用的部分：结果记录、每一步开始前的复位、常用的页面操作、手动操作检测。
// 几条原则：
//   - 一步 = 复位 → 操作 → 断言 →（失败时）截图。一步失败不拖累后面的步骤。
//   - 复位只做确定安全的操作，绝不盲按 Esc（那会拒掉审批、停掉任务）。
//   - 脚本的每次鼠标键盘输入都先给页面打标记；标记之外的输入只可能是有人手动点了窗口，记下来。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchApp, closeApp, collectErrors, readJson, redact, projectRoot } from './harness.mjs'
import { makeDemoWorkspace } from './demo-workspace.mjs'

export { assert, closeApp, collectErrors, readJson, redact, projectRoot, makeDemoWorkspace }

/** 在演示仓库里跑一条 git 命令并返回输出（带上演示用的提交身份，不碰用户的全局配置） */
export const git = (cwd, args) =>
  execFileSync('git', ['-c', 'user.name=TuForge Demo', '-c', 'user.email=demo@example.com', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

export const shots = join(projectRoot, 'screenshots')
mkdirSync(shots, { recursive: true })

/** 离线演示：不联网、不要 Key，但工具是真的（真读文件、真改文件、真跑命令） */
export const MOCK = { preset: 'mock', baseUrl: '', apiKey: '', model: 'mock', permissionMode: 'auto' }
export const ENV = { TUFORGE_MOCK_DELAY: '10' }
export const FIX_PROMPT = 'math.js 里的 add 函数有 bug，修好它'
export const BUGGY_MATH = 'function add(a, b) {\n  return a - b\n}\nmodule.exports = { add }\n'

// ───────────── 结果与日志 ─────────────
const results = []
export const log = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts)

function record(section, label, ok, extra = {}) {
  results.push({ section, label, ok, ...extra })
  const note = extra.user ? `（这期间挡下了 ${extra.user} 次非脚本输入）` : ''
  log(`  ${ok ? '✓' : '✗'} ${label}${ok ? '' : `：${String(extra.error).split('\n')[0]}`}${note}`)
  if (!ok && extra.human?.length) log(`      最近挡下的：${extra.human.join(' | ')}`)
  if (!ok && extra.state) log(`      当时界面：${extra.state}`)
}

/** 写报告（按模块合并：这次没跑的模块保留上次的结果）并打印汇总。返回这次失败的步数 */
export function finish(sections) {
  const file = join(shots, process.env.UI_REPORT ?? 'ui-verify-report.json')
  let previous = { results: [] }
  try {
    previous = JSON.parse(readFileSync(file, 'utf8'))
  } catch { /* 第一次跑，还没有报告 */ }
  const all = [...(previous.results ?? []).filter((item) => !sections.includes(item.section)), ...results]
  writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), results: all }, null, 2))
  const failed = results.filter((item) => !item.ok)
  log(`\n━━━ 这次：通过 ${results.length - failed.length}，失败 ${failed.length} ━━━`)
  for (const item of failed) log(`  ✗ [${item.section}] ${item.label}${item.shot ? `（截图 ${item.shot}）` : ''}`)
  const touched = results.filter((item) => item.user)
  if (touched.length) log(`  ⚠ 有 ${touched.length} 步期间检测到手动操作，这些步骤的结论仅供参考`)
  const pending = all.filter((item) => !item.ok)
  log(`  报告累计：${all.length - pending.length} 步通过，${pending.length} 步未通过（screenshots/ui-verify-report.json）`)
  return failed.length
}

// ───────────── 启动 ─────────────
/**
 * 启动一个隔离的应用并等界面就绪。返回这一轮验证的上下文：
 * page、dir（应用数据目录）、workspace（演示项目）、errors（控制台报错）
 */
export async function openApp(section, { workspace = makeDemoWorkspace(), settings = {}, env = {}, userDataDir } = {}) {
  const launched = await launchApp({ settings: { ...MOCK, workspace, ...settings }, env: { ...ENV, ...env }, userDataDir })
  const { app, page } = launched
  const errors = collectErrors(page)
  // 复制那几步要看剪贴板里到底复制了什么，得先授权
  await app.context().grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {})
  await page.waitForSelector('[data-testid="composer-input"]', { timeout: 30_000 })
  await page.evaluate(() => {
    window.__script = false
    window.__human = 0
    window.__humanLog = []
    // 不是脚本发的输入一律挡下。验证期间窗口弹出来抢了焦点的话，用户本来要发给别的窗口的按键会落在这里；
    // 好奇点两下也会把后面的步骤带偏。挡下的同时记个数和明细，报告里好知道这一步受没受影响。
    const guard = (event) => {
      if (window.__script) return
      window.__human++
      const target = event.target instanceof Element ? event.target : null
      window.__humanLog.push(`${event.type}${event.key ? `(${event.key})` : ''}${target ? `:${target.tagName.toLowerCase()}.${String(target.className).slice(0, 24)}` : ''}${event.isTrusted ? '' : '(synthetic)'}`)
      if (window.__humanLog.length > 12) window.__humanLog.shift()
      event.stopImmediatePropagation()
      if (event.cancelable) event.preventDefault()
    }
    for (const type of ['pointerdown', 'mousedown', 'mouseup', 'click', 'dblclick', 'keydown', 'keyup', 'keypress', 'wheel', 'touchstart', 'drop', 'compositionstart']) {
      window.addEventListener(type, guard, true)
    }
  })
  // 窗口不抢焦点：用户正在别的窗口里打字，按键不会落到这里；非要系统焦点不可的操作（剪贴板）再临时拿回来
  await app.evaluate(({ BrowserWindow }) => {
    for (const win of BrowserWindow.getAllWindows()) { win.blur(); win.setFocusable(false) }
  }).catch(() => {})
  return { app, page, dir: launched.dir, home: launched.home, workspace, errors, section }
}

/** 需要系统焦点的操作（读写剪贴板）包在这里面：临时让窗口能拿焦点，用完还给用户 */
export async function withFocus(ctx, run) {
  const set = (focusable, method) => ctx.app.evaluate(({ BrowserWindow }, { focusable, name }) => {
    for (const win of BrowserWindow.getAllWindows()) { win.setFocusable(focusable); win[name]() }
  }, { focusable, name: method }).catch(() => {})
  await set(true, 'focus')
  try {
    return await run()
  } finally {
    await set(false, 'blur')
  }
}

/**
 * 让保存对话框直接存进临时目录并返回这个目录（文件名用对话框默认路径里的）。
 * 不拦的话"导出对话"会弹出系统的保存框，自动化就卡住了。
 */
export async function captureSaveDialog(app) {
  const dir = mkdtempSync(join(tmpdir(), 'tuforge-dl-'))
  const state = await app.evaluate(({ dialog }, folder) => {
    const describe = () => {
      let owner = dialog
      while (owner && !Object.prototype.hasOwnProperty.call(owner, 'showSaveDialog')) owner = Object.getPrototypeOf(owner)
      const descriptor = owner ? Object.getOwnPropertyDescriptor(owner, 'showSaveDialog') : null
      return descriptor
        ? { own: owner === dialog, writable: Boolean(descriptor.writable), configurable: Boolean(descriptor.configurable), hasGetter: Boolean(descriptor.get), hasSetter: Boolean(descriptor.set) }
        : null
    }
    const capture = { folder, calls: [], before: describe(), after: null, installed: false, assignmentError: null, defineError: null }
    const stub = async (...args) => {
      const options = args.at(-1) ?? {}
      const rawName = String(options.defaultPath ?? 'tuforge-任务.md')
      const name = rawName.split(/[\\/]/).pop() || 'tuforge-任务.md'
      const separator = folder.includes('\\') ? '\\' : '/'
      const filePath = `${folder}${folder.endsWith(separator) ? '' : separator}${name}`
      capture.calls.push({ at: new Date().toISOString(), defaultPath: options.defaultPath ?? null, filePath })
      return { canceled: false, filePath }
    }
    try { dialog.showSaveDialog = stub } catch (err) { capture.assignmentError = String(err?.message ?? err) }
    // Windows 上直接赋值可能不生效（真对话框弹出来自动化就卡住）：没换上就强行定义
    if (dialog.showSaveDialog !== stub) {
      try {
        Object.defineProperty(dialog, 'showSaveDialog', { value: stub, writable: true, configurable: true })
      } catch (err) {
        capture.defineError = String(err?.message ?? err)
      }
    }
    capture.after = describe()
    capture.installed = dialog.showSaveDialog === stub
    globalThis.__tuforgeSaveDialogCapture = capture
    return capture
  }, dir)
  log(`  保存对话框拦截：installed=${state.installed} before=${JSON.stringify(state.before)} after=${JSON.stringify(state.after)}${state.assignmentError ? ` assignmentError=${state.assignmentError}` : ''}${state.defineError ? ` defineError=${state.defineError}` : ''}`)
  if (!state.installed) throw new Error(`保存对话框拦截没有装上：${JSON.stringify(state)}`)
  return dir
}

/** 读保存对话框拦截的调用记录；导出没落盘时靠它区分"没点到 / 没调用 / 写文件慢" */
export const saveDialogCaptureState = (app) =>
  app.evaluate(() => globalThis.__tuforgeSaveDialogCapture ?? null).catch((err) => ({ error: String(err?.message ?? err) }))

/** 跑一个模块：启动应用 → 执行 → 查控制台报错 → 关闭 */
export async function runSection(section, title, body, options = {}) {
  log(`\n━━━ ${section} ${title} ━━━`)
  // 上次失败的截图先清掉，免得新旧混淆
  for (const file of readdirSync(shots)) {
    if (file.startsWith(`FAIL-${section}-`)) rmSync(join(shots, file), { force: true })
  }
  let ctx
  try {
    ctx = await openApp(section, options)
    await body(ctx)
  } catch (err) {
    record(section, '模块本身出错了', false, { error: redact(err.stack ?? err.message) })
  } finally {
    if (ctx) {
      await consoleClean(ctx)
      await closeApp(ctx.app).catch(() => {})
    }
  }
}

/** 把这一轮攒下的控制台报错记成一步 */
export async function consoleClean(ctx) {
  // ERR_CERT_AUTHORITY_INVALID 是检查更新连 GitHub 时沙箱代理证书的问题，界面上已如实提示失败，不算应用报错
  const real = ctx.errors.filter((text) => !/Security Warning|Insecure Content-Security-Policy|ERR_CERT_AUTHORITY_INVALID/.test(text))
  record(ctx.section, '控制台无报错', real.length === 0, { error: real.map(redact).join(' | ').slice(0, 400) })
}

// ───────────── 手动操作检测 ─────────────
const humanInput = (page) => page.evaluate(() => window.__human ?? 0)

/** 执行一次脚本自己的输入操作：期间页面不会把它记成"手动操作" */
async function tagged(page, run) {
  await page.evaluate(() => { window.__script = true })
  try {
    return await run()
  } finally {
    await page.evaluate(() => { window.__script = false }).catch(() => {})
  }
}

export const click = (page, target, options) => tagged(page, () => target.click(options))
export const hover = (page, target) => tagged(page, () => target.hover())
export const press = (page, key) => tagged(page, () => page.keyboard.press(key))
export const pressOn = (page, target, key) => tagged(page, () => target.press(key))
export const fill = (page, target, text) => tagged(page, () => target.fill(text))
/** 逐字输入。options.delay 是每个字之间的毫秒数（录演示时放慢一点看得清） */
export const type = (page, target, text, options) => tagged(page, () => target.pressSequentially(text, options))
/** 从一个点拖到另一个点（拖分隔条改面板宽度） */
export const drag = (page, from, to) => tagged(page, async () => {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 10 })
  await page.mouse.up()
})

// ───────────── 一步 ─────────────
const safeName = (label) => label.replace(/[^\w\u4e00-\u9fa5-]+/g, '_').slice(0, 30)
/** 只跑名字以这些开头的步骤（UI_STEPS=首页,Ctrl+Enter）：调脚本时不用每次跑完整模块 */
const only = (process.env.UI_STEPS ?? '').split(',').filter(Boolean)

/** 一步验证。resetFirst=false 用于紧接着上一步的状态继续（比如等任务跑完） */
export async function step(ctx, label, run, { resetFirst = true } = {}) {
  if (only.length && !only.some((prefix) => label.startsWith(prefix))) return
  const { page } = ctx
  const started = Date.now()
  const theme = await page.evaluate(() => document.documentElement.dataset.theme).catch(() => '?')
  if (theme !== 'dark') log(`  ⚠ 这一步开始时主题是 ${theme}，不是脚本设置的深色：窗口被人动过`)
  if (resetFirst) await reset(ctx).catch((err) => log(`  ⚠ 复位没做干净：${err.message.split('\n')[0]}`))
  const before = await humanInput(page)
  try {
    await run()
    const user = (await humanInput(page)) - before
    record(ctx.section, label, true, { ms: Date.now() - started, ...(user ? { user } : {}) })
  } catch (err) {
    const name = `FAIL-${ctx.section}-${safeName(label)}.png`
    let taken = name
    await page.screenshot({ path: join(shots, name) }).catch(() => { taken = null })
    const user = (await humanInput(page).catch(() => before)) - before
    const human = user ? await page.evaluate(() => window.__humanLog ?? []).catch(() => []) : []
    record(ctx.section, label, false, { error: redact(err.message), shot: taken, state: await pageState(page), ...(user ? { user, human } : {}) })
  }
}

/** 失败时界面大概长什么样：一行文字，免得每次都靠截图猜 */
async function pageState(page) {
  return page.evaluate(() => {
    const describe = (el) => (el ? `${el.tagName.toLowerCase()}.${[...el.classList].slice(0, 3).join('.')}${el.textContent ? `「${el.textContent.slice(0, 24)}」` : ''}` : '无')
    return [
      `侧栏=${describe(document.querySelector('.sidebar'))}`,
      `任务行=${[...document.querySelectorAll('.thread-item')].map((el) => `[${[...el.classList].slice(1).join(' ')}|${el.getAttribute('data-status')}]${el.querySelector('.thread-title')?.textContent ?? el.textContent}`).join(' ')}`,
      `状态=${document.querySelector('[data-testid="thread-status"]')?.textContent ?? '无'}`,
      `焦点=${describe(document.activeElement)}`,
      `面板=${(document.querySelector('.panel')?.textContent ?? '').replace(/\s+/g, ' ').slice(0, 90) || '无'}`,
      `最近的工具=${[...document.querySelectorAll('.tool-row .tool-name')].slice(-5).map((el) => el.textContent).join(',') || '无'}`,
      `最后的回复=${[...document.querySelectorAll('.msg-assistant .md')].at(-1)?.textContent.replace(/\s+/g, ' ').slice(0, 60) ?? '无'}`,
      `提交记录=${(document.querySelector('[data-testid="review-commits"]')?.textContent ?? '').replace(/\s+/g, ' ').slice(0, 70) || '无'}`,
      `弹层=${[...document.querySelectorAll('.dialog-mask, .popover, .approval')].map((el) => el.className.split(' ').slice(0, 2).join('.')).join(',') || '无'}`,
      `提示=${[...document.querySelectorAll('.toast')].map((el) => `${el.className.includes('error') ? '!' : ''}${el.textContent.slice(0, 26)}`).join(' | ') || '无'}`,
      `输入框=「${document.querySelector('[data-testid="composer-input"]')?.value ?? ''}」`
    ].join('；').replace(/\s+/g, ' ')
  }).catch(() => '')
}

/** 每一步开始前把界面收拾回"干净的对话页" */
export async function reset(ctx) {
  const { page } = ctx
  const stop = page.locator('[data-testid="stop-btn"]')
  // 上一步可能留下没跑完的任务（排队的追问还会一个接一个发出去）：逐个停掉
  for (let i = 0; i < 8 && await stop.count(); i++) {
    await click(page, stop)
    await page.locator('[data-testid="stop-btn"]').waitFor({ state: 'detached', timeout: 15_000 }).catch(() => {})
    await page.waitForTimeout(300)
  }
  if (await stop.count()) throw new Error('有任务停不下来')
  await dismissOverlays(page)
  // 侧栏面板
  if (await page.locator('[data-testid="side-panel"]').count()) await closePanel(page)
  // 夜间排队的条：取消后话会回到输入框，下面统一清空
  if (await page.locator('[data-testid="night-queued"]').count()) {
    await click(page, page.locator('[data-testid="night-queued"] .btn', { hasText: '取消排队' }))
  }
  // 开关类按钮
  for (const testId of ['plan-mode', 'night-queue']) {
    const button = page.locator(`[data-testid="${testId}"]`)
    if (await button.count() && await button.evaluate((el) => el.classList.contains('pill-on'))) await click(page, button)
  }
  await setPermission(page, 'auto')
  // 输入框里的文字和图片附件
  const remove = page.locator('.attach-chip button')
  if (await remove.count()) await click(page, remove)
  const box = input(page)
  if (await box.count() && await box.inputValue()) await fill(page, box, '')
  const search = page.locator('.search-box input')
  if (await search.count() && await search.inputValue()) await fill(page, search, '')
  if (await page.locator('.sidebar-collapsed').count()) await press(page, 'Control+B')
  // 主题只可能是有人手动改的：改回深色
  const theme = await page.evaluate(() => document.documentElement.dataset.theme)
  if (theme && theme !== 'dark') await setTheme(page, 'dark')
  await page.waitForTimeout(200)
}

/** 关掉所有弹层和对话框：Esc 一次只关最上面一层 */
export async function dismissOverlays(page) {
  const open = page.locator('.dialog-mask, .popover')
  for (let i = 0; i < 8 && await open.count(); i++) {
    await press(page, 'Escape')
    await page.waitForTimeout(150)
  }
  if (await open.count()) throw new Error('有弹层关不掉')
}

export async function closePanel(page) {
  await click(page, page.locator('[data-testid="panel-close"]'))
  await page.locator('[data-testid="side-panel"]').waitFor({ state: 'detached', timeout: 5000 })
}

// ───────────── 常用查询 ─────────────
export const input = (page) => page.locator('[data-testid="composer-input"]')
export const statusText = async (page) => (await page.locator('[data-testid="thread-status"]').innerText().catch(() => ''))
export const bodyText = (page) => page.locator('body').innerText()
export const threadCount = (page) => page.locator('[data-testid="thread-item"]').count()
export const activeThread = (page) => page.locator('.thread-item-active')
export const focused = (page, target) => target.evaluate((el) => el === document.activeElement)
export const pillOn = (target) => target.evaluate((el) => el.classList.contains('pill-on'))
export const shot = (page, name) => page.screenshot({ path: join(shots, `${name}.png`) })

export const see = (page, testId, timeout = 8000) =>
  page.locator(`[data-testid="${testId}"]`).first().waitFor({ state: 'visible', timeout })
export const gone = (page, selector, timeout = 10_000) =>
  page.waitForFunction((s) => !document.querySelector(s), selector, { timeout })
/** 等顶栏的状态文字包含这段（"运行中""已完成""等待你确认""已停止"…） */
export const waitStatus = (page, text, timeout = 60_000) => page.waitForFunction(
  (expected) => (document.querySelector('[data-testid="thread-status"]')?.textContent ?? '').includes(expected),
  text,
  { timeout }
)
/** 等一个条件成立（在页面里判断） */
export const until = (page, fn, arg, timeout = 10_000) => page.waitForFunction(fn, arg, { timeout })

/** 当前审批卡的签名（没有审批就是 null）；用它区分"同一张卡还没处理"和"下一张卡已经来了" */
export const approvalSignature = (page) => page.evaluate(() => {
  const card = document.querySelector('.approval')
  return card ? card.textContent.replace(/\s+/g, ' ').trim() : null
}).catch(() => null)

/** 轮询等审批卡出现；notSignature 给定时还要等它换成另一张卡 */
export async function waitApproval(page, { notSignature = null, timeout = 30_000 } = {}) {
  const deadline = Date.now() + timeout
  let last = null
  while (Date.now() < deadline) {
    last = await approvalSignature(page)
    if (last && last !== notSignature) return last
    await page.waitForTimeout(75)
  }
  throw new Error(`等不到${notSignature ? '下一张' : ''}审批卡（最后看到：${last ?? '无'}）`)
}

/**
 * 用快捷键处理当前审批卡（Enter 允许 / Esc 拒绝）。
 * Windows 上偶发第一次按键没落到输入框、或审批状态还没同步：只要还是同一张卡，
 * 就重新点回输入框再按（最多 maxPresses 次）。装一个 MutationObserver 盯着卡片，
 * 只要它消失或换了内容就立刻停手，绝不把重试按键打到下一张卡上。
 */
export async function pressApprovalKey(page, key, { timeout = 15_000, maxPresses = 5 } = {}) {
  const before = await waitApproval(page, { timeout })
  await page.evaluate((expected) => {
    window.__tuforgeApprovalWatch?.observer?.disconnect()
    const watch = { changed: false, seen: [] }
    const check = () => {
      const card = document.querySelector('.approval')
      const signature = card ? card.textContent.replace(/\s+/g, ' ').trim() : null
      if (signature !== expected) {
        watch.changed = true
        if (watch.seen.at(-1) !== signature) watch.seen.push(signature)
      }
    }
    watch.observer = new MutationObserver(check)
    watch.observer.observe(document.body, { childList: true, subtree: true, characterData: true })
    window.__tuforgeApprovalWatch = watch
  }, before)
  const deadline = Date.now() + timeout
  let presses = 0
  let lastPressAt = 0
  let state = null
  try {
    while (Date.now() < deadline) {
      const snapshot = await page.evaluate(() => {
        const card = document.querySelector('.approval')
        const box = document.querySelector('[data-testid="composer-input"]')
        return {
          signature: card ? card.textContent.replace(/\s+/g, ' ').trim() : null,
          changed: Boolean(window.__tuforgeApprovalWatch?.changed),
          value: box?.value ?? null,
          focused: Boolean(box && document.activeElement === box),
          active: document.activeElement ? `${document.activeElement.tagName.toLowerCase()}.${String(document.activeElement.className).slice(0, 32)}` : '无'
        }
      })
      state = snapshot
      if (snapshot.changed || snapshot.signature !== before) {
        log(`  快捷键审批 ${key}：按了 ${presses} 次，审批卡已${snapshot.signature ? '换成下一张' : '消失'}`)
        return { before, after: snapshot.signature, presses }
      }
      // 输入框有字时 Enter/Esc 不是审批快捷键：等它清空（排队发出）再按，不抢跑
      if (!snapshot.value && presses < maxPresses && Date.now() - lastPressAt >= 700) {
        if (!snapshot.focused) await click(page, input(page)).catch(() => {})
        // 点回输入框的间隙里卡片可能已经换了：再确认一次还是同一张、输入框还是空的
        const recheck = await page.evaluate(() => {
          const card = document.querySelector('.approval')
          const box = document.querySelector('[data-testid="composer-input"]')
          return {
            signature: card ? card.textContent.replace(/\s+/g, ' ').trim() : null,
            changed: Boolean(window.__tuforgeApprovalWatch?.changed),
            value: box?.value ?? null,
            focused: Boolean(box && document.activeElement === box)
          }
        })
        if (recheck.changed || recheck.signature !== before) continue
        if (!recheck.value && recheck.focused) {
          await press(page, key)
          presses++
          lastPressAt = Date.now()
        }
      }
      await page.waitForTimeout(75)
    }
    throw new Error(`快捷键 ${key} 按了 ${presses} 次，同一张审批卡还在（输入框=${JSON.stringify(state?.value)} 焦点=${state?.active} 卡片=${before.slice(0, 80)}）`)
  } finally {
    await page.evaluate(() => {
      window.__tuforgeApprovalWatch?.observer?.disconnect()
      delete window.__tuforgeApprovalWatch
    }).catch(() => {})
  }
}

// ───────────── 常用操作 ─────────────
/** 发一条消息：等到运行中，再等到结束 */
export async function send(page, text, { key = 'Enter', done = '已完成', timeout = 60_000 } = {}) {
  await fill(page, input(page), text)
  await press(page, key)
  await waitStatus(page, '运行中', 15_000)
  await waitStatus(page, done, timeout)
}

const idle = (page) => page.locator('[data-testid="stop-btn"]').count().then((n) => n === 0)

/** 逐个审批模式下点掉冒出来的审批，直到这一轮结束 */
export async function approveAll(page, button = '允许', timeout = 60_000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await idle(page)) break
    const signature = await approvalSignature(page)
    if (signature) {
      // 同一张卡点一次就等它消失/换卡；超时还没变才重点，避免连点打到下一张卡
      for (let attempt = 0; attempt < 4 && Date.now() < deadline; attempt++) {
        await click(page, page.locator('.approval .btn', { hasText: button }).first()).catch(() => {})
        const waitUntil = Math.min(deadline, Date.now() + 3000)
        while (Date.now() < waitUntil) {
          if ((await idle(page)) || (await approvalSignature(page)) !== signature) break
          await page.waitForTimeout(75)
        }
        if ((await idle(page)) || (await approvalSignature(page)) !== signature) break
        log(`  审批按钮「${button}」点了没反应，重试（第 ${attempt + 2} 次）`)
      }
    } else {
      await page.waitForTimeout(100)
    }
  }
  if (!(await idle(page))) throw new Error('等不到这一轮结束')
  await waitStatus(page, '已完成')
}

/** 逐个审批模式下把这一轮和排队的追问全部跑完 */
export async function approveEverything(page) {
  const queued = page.locator('[data-testid="followup-queue"]')
  for (let i = 0; i < 8; i++) {
    await page.waitForTimeout(400)
    // 排队的追问是在这一轮结束的那一刻发出的：闲下来之后再确认一下，别赶在两个任务之间
    if ((await idle(page)) && !(await queued.count())) {
      await page.waitForTimeout(700)
      if ((await idle(page)) && !(await queued.count())) return
    }
    await approveAll(page)
  }
  if (!(await idle(page))) throw new Error('排队的追问没跑完')
}

/** 切换"自动执行 / 逐个审批" */
export async function setPermission(page, mode) {
  const button = page.locator('[data-testid="permission-mode"]')
  const wanted = mode === 'ask' ? '逐个审批' : '自动执行'
  for (let i = 0; i < 4; i++) {
    if ((await button.innerText()).includes(wanted)) return
    await click(page, button)
    // 等按钮文字真的变成目标模式再判断，不靠固定 sleep 猜渲染时序
    const changed = await page.waitForFunction(
      (text) => (document.querySelector('[data-testid="permission-mode"]')?.textContent ?? '').includes(text),
      wanted,
      { timeout: 2000 }
    ).then(() => true).catch(() => false)
    if (changed) return
  }
  throw new Error(`权限模式切不到"${wanted}"`)
}

/** 在设置里选主题 */
export async function setTheme(page, id) {
  await press(page, 'Control+Comma')
  await click(page, page.locator('[data-testid="settings-tab-appearance"]'))
  await click(page, page.locator(`[data-testid="theme-${id}"]`))
  await page.waitForFunction((t) => document.documentElement.dataset.theme === t, id)
  await press(page, 'Escape')
  await gone(page, '.dialog-mask')
}

/** 新建一个任务并等它成为当前任务 */
export async function newThread(page) {
  const before = await threadCount(page)
  await press(page, 'Control+N')
  await page.waitForFunction((n) => document.querySelectorAll('[data-testid="thread-item"]').length === n + 1, before)
  await activeThread(page).waitFor({ state: 'visible' })
}

/** 在顶栏改标题：点标题 → 输入 → 回车 */
export async function renameFromTop(page, title) {
  await click(page, page.locator('[data-testid="thread-title"]'))
  const box = page.locator('[data-testid="title-input"]')
  await box.waitFor({ state: 'visible', timeout: 5000 })
  await fill(page, box, title)
  await press(page, 'Enter')
  await page.waitForFunction((t) => document.querySelector('[data-testid="thread-title"]')?.textContent?.trim() === t, title, { timeout: 5000 })
}

/** 等应用数据目录里的 json 满足条件（保存是异步的） */
export async function waitJson(dir, name, check, timeout = 5000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const data = readJson(dir, name)
    if (data && check(data)) return data
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`${name} 在 ${timeout} 毫秒内没有变成期望的样子`)
}

/** 某个线程的会话记录；不传 id 就是当前线程 */
export const activeSession = (ctx) => pageSession(ctx)
export async function pageSession(ctx, sessionId) {
  const id = sessionId ?? (await activeThread(ctx.page).getAttribute('data-session-id'))
  const entry = readJson(ctx.dir, 'sessions.json')?.sessions?.[id]
  assert.ok(entry, `会话文件里没有线程 ${id}`)
  return entry
}

/** 现算 math.js 的 add。每次重新执行文件内容（require 有缓存，会读到旧文件） */
export const mathAdd = (workspace) => {
  const module = { exports: {} }
  new Function('module', 'exports', readFileSync(join(workspace, 'math.js'), 'utf8'))(module, module.exports)
  return module.exports.add
}
export const writeMath = (workspace, text) => writeFileSync(join(workspace, 'math.js'), text)

/** 一张 1×1 的 PNG，给"图片附件"用 */
export const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
)
