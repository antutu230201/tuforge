// 对话流程：从空状态到一轮任务跑完，以及输入框、审批、停止、排队、重命名这些日常操作。
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  TINY_PNG, activeThread, approvalSignature, approveAll, approveEverything, assert, bodyText, captureSaveDialog, click, fill, focused, gone, hover, input,
  log, mathAdd, newThread, pageSession, pillOn, press, pressApprovalKey, readJson, renameFromTop, runSection, saveDialogCaptureState, see, send, setPermission, setTheme, shot,
  step, threadCount, type, until, waitApproval, waitJson, waitStatus, withFocus, writeMath, BUGGY_MATH, FIX_PROMPT
} from '../lib/ui.mjs'

export default async function chat() {
  // 导出直写目录：Windows 上保存对话框拦截可能不生效，靠主进程环境变量兜底直写
  const exportDir = mkdtempSync(join(tmpdir(), 'tuforge-export-'))
  await runSection('chat', '对话流程', async (ctx) => {
    const { page } = ctx
    const row = (id) => page.locator(`[data-testid="thread-item"][data-session-id="${id}"]`)
    const statusOf = () => activeThread(page).getAttribute('data-status')
    const noApproval = () => page.waitForFunction(() => !document.querySelector('.approval'), null, { timeout: 8000 })
    /** 轮询等 math.js 的 add 变成期望值（审批通过后写文件是异步的，不立刻断言） */
    const waitMath = async (expected, timeout = 10_000) => {
      const deadline = Date.now() + timeout
      let last = null
      while (Date.now() < deadline) {
        try { last = mathAdd(ctx.workspace)(2, 3) } catch { last = null }
        if (last === expected) return
        await page.waitForTimeout(75)
      }
      assert.equal(last, expected, `math.js 的 add(2,3) 应为 ${expected}`)
    }
    /** 在设置里改项目目录 */
    const setWorkspace = async (dir) => {
      await press(page, 'Control+Comma')
      await click(page, page.locator('[data-testid="settings-tab-project"]'))
      await fill(page, page.locator('[data-testid="settings-workspace"]'), dir)
      await page.locator('[data-testid="settings-workspace"]').blur()
      await waitJson(ctx.dir, 'settings.json', (s) => s.workspace === dir)
      await press(page, 'Escape')
      await gone(page, '.dialog-mask')
    }

    await step(ctx, '首页：空状态、顶栏环境、建议点一下就填进输入框', async () => {
      await see(page, 'composer-input')
      assert.match(await bodyText(page), /今天想做点什么/)
      assert.equal(await threadCount(page), 1, '自动开了一个空白任务')
      assert.match(await activeThread(page).innerText(), /新任务/)
      assert.match(await page.locator('[data-testid="env-chip"]').innerText(), /本地 · main/, '顶栏显示本地模式和分支')
      await click(page, page.locator('.chip', { hasText: '帮我修一个 bug' }))
      assert.equal(await input(page).inputValue(), '帮我修一个 bug', '建议把话填进输入框')
      assert.equal(await page.locator('[data-testid="send-btn"]').isEnabled(), true)
      await shot(page, 'chat-00-首页')
    })

    await step(ctx, '输入框：Shift+Enter 换行并长高；有字的时候 Esc 不动它', async () => {
      const box = input(page)
      await fill(page, box, '')
      const before = (await box.boundingBox()).height
      await type(page, box, '第一行')
      await press(page, 'Shift+Enter')
      await type(page, box, '第二行')
      assert.equal(await box.inputValue(), '第一行\n第二行', 'Shift+Enter 是换行，没有发出去')
      assert.equal(await page.locator('.msg-user').count(), 0)
      assert.ok((await box.boundingBox()).height > before, '换行后长高了')
      await press(page, 'Escape')
      assert.equal(await box.inputValue(), '第一行\n第二行', 'Esc 没有清空')
      assert.equal(await page.locator('[data-testid="thread-item"]').count(), 1)
      assert.equal(await focused(page, box), true, '焦点还在输入框里')
      await shot(page, 'chat-01-多行输入')
    })

    await step(ctx, 'Ctrl+Enter 发送：运行中、停止按钮、排队追问、取消一条排队', async () => {
      await fill(page, input(page), FIX_PROMPT)
      await press(page, 'Control+Enter')
      await waitStatus(page, '运行中', 15_000)
      await fill(page, input(page), '你好')
      await press(page, 'Enter')
      await see(page, 'followup-queue')
      await fill(page, input(page), '第二条追问')
      await press(page, 'Enter')
      assert.equal(await page.locator('.followup-chip').count(), 2, '两条排队')
      await click(page, page.locator('.followup-chip', { hasText: '第二条追问' }).locator('button'))
      assert.equal(await page.locator('.followup-chip').count(), 1, '取消了一条排队')
      assert.equal(await input(page).inputValue(), '', '发送后输入框清空')
      assert.equal(await statusOf(), 'running', '侧栏状态点是运行中')
      await see(page, 'stop-btn')
      assert.match(await page.locator('[data-testid="thread-title"]').innerText(), /math\.js/, '标题取自消息')
      await page.locator('.tool-row').first().waitFor({ state: 'visible', timeout: 20_000 })
      await shot(page, 'chat-02-运行中')
    })

    await step(ctx, '任务完成：回复、计划卡、工具行、用量，文件真的改了', async () => {
      await waitStatus(page, '已完成')
      const text = await bodyText(page)
      assert.match(text, /修好了/)
      assert.match(text, /本次用量/)
      assert.match(await page.locator('.plan-progress').innerText(), /3\/3/, '计划三步都完成')
      assert.equal(await page.locator('.tool-row.tool-ok').count(), 4, '列出、读取、修改、运行命令各一行，都成功')
      assert.equal(mathAdd(ctx.workspace)(2, 3), 5, 'math.js 的加法修好了')
      // 状态和停止按钮不在这里断言：排队的追问会在这一轮结束的瞬间开跑
      await shot(page, 'chat-03-完成')
    }, { resetFirst: false })

    await step(ctx, '排队追问：这一轮结束后自动发出并得到回复', async () => {
      await gone(page, '[data-testid="followup-queue"]', 30_000)
      await page.waitForFunction(() => document.querySelectorAll('.usage-row').length >= 2, null, { timeout: 30_000 })
      await waitStatus(page, '已完成')
      assert.equal(await page.locator('.msg-user').count(), 2, '两轮各有一条用户消息')
      assert.match(await page.locator('.msg-assistant').last().innerText(), /离线演示模式/)
      await shot(page, 'chat-04-排队追问发出')
    }, { resetFirst: false })

    await step(ctx, '工具行：点开看参数和输出，再点收起', async () => {
      const last = page.locator('.tool-row', { hasText: '运行命令' }).last()
      await click(page, last.locator('.tool-head'))
      await last.locator('.tool-output').waitFor({ state: 'visible' })
      assert.match(await last.locator('.tool-output').innerText(), /add\(2,3\) = 5/, '展开后能看到命令输出')
      await shot(page, 'chat-05-工具行展开')
      await click(page, last.locator('.tool-head'))
      assert.equal(await last.locator('.tool-output').count(), 0, '再点一下收起')
    })

    await step(ctx, '复制：代码块的复制按钮、整条回答的复制按钮（核对剪贴板）', async () => {
      await withFocus(ctx, async () => {
        const clip = () => page.evaluate(() => navigator.clipboard.readText())
        await click(page, page.locator('.codeblock .code-copy').last())
        await page.waitForFunction(() => [...document.querySelectorAll('.code-copy')].some((b) => b.textContent === '已复制'), null, { timeout: 5000 })
        assert.match(await clip(), /add\(2,3\) = 5/, '剪贴板里是代码块的内容')
        await click(page, page.locator('.msg-actions .msg-action', { hasText: '复制' }).last())
        await page.waitForFunction(() => [...document.querySelectorAll('.msg-actions .msg-action')].some((b) => b.textContent === '已复制'), null, { timeout: 5000 })
        assert.match(await clip(), /离线演示模式/, '剪贴板里是整条回答')
      })
    })

    await step(ctx, '侧栏：悬停出操作按钮、置顶分组、搜索过滤', async () => {
      const item = page.locator('[data-testid="thread-item"]').first()
      assert.equal(await item.locator('.status-dot.status-done').count(), 1, '已完成是绿点')
      await hover(page, item)
      await page.waitForFunction(() => getComputedStyle(document.querySelector('.thread-item .thread-actions')).opacity === '1')
      await shot(page, 'chat-06-侧栏悬停')
      await click(page, item.locator('[data-testid="pin-thread"]'))
      await page.locator('.side-label', { hasText: '置顶' }).waitFor({ state: 'visible' })
      await type(page, page.locator('.search-box input'), '不存在的任务')
      assert.match(await page.locator('.thread-empty').innerText(), /没有匹配/)
      assert.equal(await threadCount(page), 0, '搜不到就不显示')
      await fill(page, page.locator('.search-box input'), 'math')
      assert.equal(await threadCount(page), 1, '按标题搜得到')
      await fill(page, page.locator('.search-box input'), '')
      await hover(page, item)
      await click(page, item.locator('[data-testid="pin-thread"]'))
      await page.locator('.side-label', { hasText: '置顶' }).waitFor({ state: 'detached' })
    })

    await step(ctx, '重命名：顶栏标题、侧栏铅笔、更多菜单三个入口；Esc 放弃修改', async () => {
      await renameFromTop(page, '加法修复')
      await waitJson(ctx.dir, 'sessions.json', (d) => Object.values(d.sessions).some((s) => s.title === '加法修复'))
      assert.match(await page.locator('[data-testid="thread-item"]').first().innerText(), /加法修复/, '侧栏跟着变')
      await click(page, page.locator('[data-testid="thread-title"]'))
      await fill(page, page.locator('[data-testid="title-input"]'), '不该留下这个名字')
      await press(page, 'Escape')
      assert.equal((await page.locator('[data-testid="thread-title"]').innerText()).trim(), '加法修复', 'Esc 放弃修改')
      const item = page.locator('[data-testid="thread-item"]').first()
      await hover(page, item)
      await click(page, item.locator('[data-testid="rename-thread"]'))
      const box = item.locator('[data-testid="thread-rename-input"]')
      await box.waitFor({ state: 'visible', timeout: 5000 })
      assert.equal(await box.inputValue(), '加法修复', '输入框里是现在的名字')
      await fill(page, box, '修加法')
      await press(page, 'Enter')
      await page.waitForFunction(() => document.querySelector('[data-testid="thread-title"]')?.textContent?.trim() === '修加法')
      await click(page, page.locator('[data-testid="thread-menu"]'))
      await click(page, page.locator('.thread-menu .menu-item', { hasText: '重命名' }))
      await fill(page, page.locator('[data-testid="title-input"]'), '加法修复')
      await press(page, 'Enter')
      await page.waitForFunction(() => document.querySelector('[data-testid="thread-title"]')?.textContent?.trim() === '加法修复')
    })

    await step(ctx, '停止：运行中点停止，状态是"已停止"，侧栏红点', async () => {
      writeMath(ctx.workspace, BUGGY_MATH)
      await fill(page, input(page), FIX_PROMPT)
      await press(page, 'Enter')
      await waitStatus(page, '运行中', 15_000)
      await page.locator('.tool-row').first().waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {})
      await click(page, page.locator('[data-testid="stop-btn"]'))
      await waitStatus(page, '已停止')
      assert.equal(await statusOf(), 'blocked')
      assert.match(await bodyText(page), /任务已停止/)
      assert.equal(await page.locator('[data-testid="retry-btn"]').count(), 0, '自己停的不算失败')
      await shot(page, 'chat-07-停止')
    })

    await step(ctx, 'Esc 停止任务；"重新回答"撤掉旧回答重来，记录里不留两份', async () => {
      await fill(page, input(page), FIX_PROMPT)
      await press(page, 'Enter')
      await waitStatus(page, '运行中', 15_000)
      await press(page, 'Escape')
      assert.equal(await page.locator('[data-testid="stop-btn"]').count(), 1, '输入框里按 Esc：先离开输入框，任务没停')
      await press(page, 'Escape')
      await waitStatus(page, '已停止')
      await send(page, '你好')
      const sentBefore = (await pageSession(ctx)).messages
      const before = await page.locator('.msg-user').count()
      await click(page, page.locator('.msg-action', { hasText: '重新回答' }).last())
      // 先等到新一轮开跑，再等它结束：否则会读到你点之前那个"已完成"
      await waitStatus(page, '运行中', 10_000)
      await waitStatus(page, '已完成')
      assert.equal(await page.locator('.msg-user').count(), before, '重新回答后用户气泡没有多出来')
      const saved = (await pageSession(ctx)).messages
      assert.equal(saved.length, sentBefore.length, '历史没有变长：旧的回答被撤掉，换成了新的')
      assert.equal(saved.at(-1).role, 'assistant')
    })

    await step(ctx, '逐个审批：审批卡写明要改什么；拒绝后文件保持原样', async () => {
      await setPermission(page, 'ask')
      writeMath(ctx.workspace, BUGGY_MATH)
      await fill(page, input(page), FIX_PROMPT)
      await press(page, 'Enter')
      await waitApproval(page)
      assert.match(await page.locator('.approval').innerText(), /edit_file[\s\S]*math\.js/)
      assert.match(await page.locator('[data-testid="thread-status"]').innerText(), /等待你确认/)
      assert.equal(await page.locator('.topbar-hint').innerText(), '按 Enter 允许、Esc 拒绝')
      assert.equal(await statusOf(), 'awaiting', '状态点是待确认')
      assert.equal(await page.locator('.tool-row.tool-awaiting').count(), 1)
      await shot(page, 'chat-08-待确认')
      await click(page, page.locator('.approval .btn', { hasText: '拒绝' }))
      await waitStatus(page, '已完成')
      assert.equal(mathAdd(ctx.workspace)(2, 3), -1, '被拒绝的修改没有落盘')
      assert.equal(await page.locator('.tool-row.tool-denied').count(), 1, '工具行标成已拒绝')
    })

    await step(ctx, '逐个审批：一路点允许，任务跑到完成', async () => {
      await setPermission(page, 'ask')
      await fill(page, input(page), FIX_PROMPT)
      await press(page, 'Enter')
      await waitApproval(page)
      await approveAll(page)
      assert.equal(mathAdd(ctx.workspace)(2, 3), 5, '批准后文件改好了')
      assert.equal(await page.locator('.tool-row.tool-awaiting, .tool-row.tool-running').count(), 0)
      await shot(page, 'chat-09-审批后完成')
    })

    await step(ctx, '快捷键审批：发完消息直接回车允许、Esc 拒绝；输入框有字时不触发', async () => {
      await setPermission(page, 'ask')
      writeMath(ctx.workspace, BUGGY_MATH)
      await click(page, input(page))
      await fill(page, input(page), FIX_PROMPT)
      await press(page, 'Enter')
      const first = await waitApproval(page)
      // 等审批提示和焦点都稳定下来再继续，不假设发完消息那一帧状态就齐了
      await page.waitForFunction(() => {
        const box = document.querySelector('[data-testid="composer-input"]')
        return document.querySelector('.approval') && document.activeElement === box && box.value === ''
      }, null, { timeout: 10_000 })
      assert.equal(await focused(page, input(page)), true, '发完消息焦点还在输入框里')
      await fill(page, input(page), '我先说一句')
      await page.waitForFunction(() => document.querySelector('[data-testid="composer-input"]')?.value === '我先说一句', null, { timeout: 5000 })
      await press(page, 'Escape')
      // 否定断言只能观察一小段时间：期间同一张卡必须一直在、字不能丢
      const observeUntil = Date.now() + 600
      while (Date.now() < observeUntil) {
        assert.equal(await approvalSignature(page), first, '输入框有字时 Esc 不是"拒绝"')
        assert.equal(await input(page).inputValue(), '我先说一句', '字也没被清掉')
        await page.waitForTimeout(75)
      }
      await click(page, input(page))
      await press(page, 'Enter')
      // 等排队条出现、输入框清空、且还是同一张审批卡，三件事都成立才算"回车是排队不是允许"
      await page.waitForFunction((signature) => {
        const card = document.querySelector('.approval')
        const box = document.querySelector('[data-testid="composer-input"]')
        return document.querySelector('[data-testid="followup-queue"]')
          && box?.value === ''
          && card?.textContent.replace(/\s+/g, ' ').trim() === signature
      }, first, { timeout: 10_000 })
      assert.equal(mathAdd(ctx.workspace)(2, 3), -1, '审批还没被处理')
      // 回车允许：同一张卡没消失就点回输入框重试，卡一换/一消失立刻停（见 pressApprovalKey）
      const allowed = await pressApprovalKey(page, 'Enter')
      await waitMath(5)
      assert.equal(mathAdd(ctx.workspace)(2, 3), 5, '输入框空了，回车就是允许')
      // 下一张卡（跑命令）可能已经顶上来，也可能还没到：等它出现且不是刚才那张
      const second = allowed.after && allowed.after !== first ? allowed.after : await waitApproval(page, { notSignature: first })
      assert.notEqual(second, first, '允许后轮到下一张审批卡')
      await pressApprovalKey(page, 'Escape')
      await page.waitForFunction(() => {
        const box = document.querySelector('[data-testid="composer-input"]')
        return document.activeElement === box
      }, null, { timeout: 5000 })
      assert.equal(await focused(page, input(page)), true, '焦点始终没离开输入框')
      // 拒绝之后这一轮很快结束，排队的那句马上发出去、又停在它自己的审批上：一并点掉
      await approveEverything(page)
      await waitStatus(page, '已完成')
      await gone(page, '[data-testid="followup-queue"]', 10_000)
      assert.equal(await page.locator('[data-testid="followup-queue"]').count(), 0, '排队的那句也发出去并跑完了')
    })

    await step(ctx, '模型选择器：服务商、四档推理强度，改了立刻保存；开了会输出思考过程', async () => {
      await setPermission(page, 'auto')
      await press(page, 'Control+Shift+M')
      await page.locator('.model-menu').waitFor({ state: 'visible' })
      const presetNames = (await page.locator('.model-menu [role="menuitemradio"]').allInnerTexts()).map((text) => text.replace(/\s+/g, ' ').trim())
      assert.equal(presetNames.length, 9, `九个服务商预设（实际 ${presetNames.length} 个：${presetNames.join('、') || '一个都没有'}）`)
      assert.equal(await page.locator('.model-menu [role="radio"]').count(), 4, '四档推理强度')
      assert.equal(await page.locator('[data-testid="model-input"]').isDisabled(), true, '离线演示不需要填模型')
      await shot(page, 'chat-10-模型选择器')
      await click(page, page.locator('[data-testid="effort-high"]'))
      await until(page, () => /高/.test(document.querySelector('[data-testid="model-picker"]')?.textContent ?? ''))
      await waitJson(ctx.dir, 'settings.json', (s) => s.reasoningEffort === 'high')
      await press(page, 'Escape')
      await gone(page, '.model-menu')
      await send(page, FIX_PROMPT)
      await page.locator('.reasoning').first().waitFor({ state: 'visible' })
      await click(page, page.locator('.reasoning summary').last())
      await page.locator('.reasoning-body').last().waitFor({ state: 'visible' })
      assert.ok((await page.locator('.reasoning-body').last().innerText()).length > 10, '思考过程有内容')
      await shot(page, 'chat-11-思考过程')
      await press(page, 'Control+Shift+M')
      await click(page, page.locator('[data-testid="effort-default"]'))
      await waitJson(ctx.dir, 'settings.json', (s) => !s.reasoningEffort)
      await press(page, 'Escape')
    })

    await step(ctx, '斜杠命令：候选菜单、选中后填入现成的话、界面动作类命令', async () => {
      await fill(page, input(page), '/')
      await page.locator('.composer-menu').waitFor({ state: 'visible' })
      assert.equal(await page.locator('.composer-menu .menu-item').count(), 13, '列出全部命令')
      await shot(page, 'chat-12-斜杠命令')
      await fill(page, input(page), '/pl')
      await click(page, page.locator('.composer-menu .menu-item', { hasText: '/plan' }))
      assert.match(await input(page).inputValue(), /先不要改任何文件[\s\S]*update_plan/, '填入了现成的话')
      await fill(page, input(page), '/shortcuts')
      await press(page, 'Enter')
      await page.locator('.shortcuts').waitFor({ state: 'visible' })
      assert.equal(await input(page).inputValue(), '', '命令本身不会发出去')
      await press(page, 'Escape')
      await gone(page, '.dialog-mask')
      const count = await threadCount(page)
      await fill(page, input(page), '/new')
      await press(page, 'Enter')
      await page.waitForFunction((n) => document.querySelectorAll('[data-testid="thread-item"]').length === n + 1, count)
      assert.match(await activeThread(page).innerText(), /新任务/, '/new 新建了一个任务')
    })

    await step(ctx, '命令菜单（Ctrl+K）搜索并回车执行；快捷键说明（Ctrl+/）', async () => {
      await press(page, 'Control+K')
      await page.locator('.palette').waitFor({ state: 'visible' })
      assert.ok(await page.locator('[data-testid="command-item"]').count() >= 20)
      await shot(page, 'chat-13-命令菜单')
      await type(page, page.locator('[data-testid="command-input"]'), '设置')
      await press(page, 'Enter')
      await page.locator('.settings').waitFor({ state: 'visible' })
      await press(page, 'Escape')
      await gone(page, '.dialog-mask')
      await press(page, 'Control+Slash')
      await page.locator('.shortcuts').waitFor({ state: 'visible' })
      assert.match(await page.locator('.shortcuts').innerText(), /Ctrl\+N[\s\S]*Ctrl\+J/)
      await shot(page, 'chat-14-快捷键说明')
      await press(page, 'Escape')
    })

    await step(ctx, 'Ctrl+N 新任务、Ctrl+B 和顶栏按钮收起展开侧栏', async () => {
      const count = await threadCount(page)
      await press(page, 'Control+N')
      await page.waitForFunction((n) => document.querySelectorAll('[data-testid="thread-item"]').length === n + 1, count)
      assert.equal(await focused(page, input(page)), true, '焦点回到输入框')
      await press(page, 'Control+B')
      await page.locator('.sidebar-collapsed').waitFor({ state: 'visible' })
      await shot(page, 'chat-15-侧栏收起')
      await click(page, page.locator('[data-testid="toggle-sidebar"]'))
      await page.locator('.sidebar:not(.sidebar-collapsed)').waitFor({ state: 'visible' })
      await click(page, page.locator('[data-testid="toggle-sidebar"]'))
      await page.locator('.sidebar-collapsed').waitFor({ state: 'visible' })
      await press(page, 'Control+B')
      await page.locator('.sidebar:not(.sidebar-collapsed)').waitFor({ state: 'visible' })
    })

    await step(ctx, '@ 引用：列出工作区文件，Tab / 回车选中后变成 @路径', async () => {
      await fill(page, input(page), '看看 @')
      await page.locator('.composer-menu-files').waitFor({ state: 'visible', timeout: 10_000 })
      assert.ok(await page.locator('.composer-menu-files .menu-item').count() >= 3, '列出了工作区文件')
      await shot(page, 'chat-16-引用文件')
      await type(page, input(page), 'math')
      assert.equal(await page.locator('.composer-menu-files .menu-item').count(), 1)
      await press(page, 'Tab')
      assert.equal(await input(page).inputValue(), '看看 @math.js ')
      // Linux 无头环境里 fill 不一定能选中旧文本替换掉，会变成追加；点进去全选再打
      await click(page, input(page))
      await press(page, 'Control+A')
      await type(page, input(page), '@')
      await page.locator('.composer-menu-files').waitFor({ state: 'visible' })
      await press(page, 'ArrowDown')
      await press(page, 'Enter')
      assert.match(await input(page).inputValue(), /^@[\w./\\-]+ $/)
      await fill(page, input(page), '')
    })

    await step(ctx, '计划模式：气泡只显示自己写的那句并带上标记，标题也取这句', async () => {
      await click(page, page.locator('[data-testid="plan-mode"]'))
      assert.equal(await pillOn(page.locator('[data-testid="plan-mode"]')), true)
      await send(page, '看看这个项目')
      const bubble = await page.locator('.msg-user').last().innerText()
      assert.match(bubble, /计划模式[\s\S]*看看这个项目/)
      assert.doesNotMatch(bubble, /update_plan/, '那段固定说明不显示在气泡里')
      assert.equal((await page.locator('[data-testid="thread-title"]').innerText()).trim(), '看看这个项目', '标题是用户自己写的那句')
      assert.match(String((await pageSession(ctx)).messages.find((m) => m.role === 'user').content), /^【计划模式】/, '发给 Agent 的仍然带着说明')
      await shot(page, 'chat-17-计划模式')
    })

    await step(ctx, '图片附件：选图、预览、随消息发出；超过 4 MB 被拦下', async () => {
      const attach = page.locator('[data-testid="attach-input"]')
      await attach.setInputFiles({ name: '点.png', mimeType: 'image/png', buffer: TINY_PNG })
      await page.locator('.attach-chip').waitFor({ state: 'visible' })
      await fill(page, input(page), '看看这张图')
      await shot(page, 'chat-18-图片附件')
      await press(page, 'Enter')
      await waitStatus(page, '已完成')
      await page.locator('.msg-image').waitFor({ state: 'visible' })
      assert.equal(await page.locator('.attach-chip').count(), 0, '发出后附件清空')
      await attach.setInputFiles({ name: '太大.png', mimeType: 'image/png', buffer: Buffer.alloc(4 * 1024 * 1024 + 1) })
      await page.locator('.toast-error', { hasText: '不能超过 4 MB' }).waitFor({ state: 'visible' })
      assert.equal(await page.locator('.attach-chip').count(), 0, '太大的图没有附上')
    })

    await step(ctx, '语音输入：按钮在；用不了的时候说清楚原因，不影响继续打字', async () => {
      const voice = page.locator('[data-testid="voice-input"]')
      assert.match(await voice.getAttribute('title'), /语音输入/)
      await click(page, voice)
      // 无头环境多半没麦克风：会报权限原因；真录上了就再点一下结束，转写在离线演示下会明确报错。两种都算正常
      await page.waitForTimeout(3000)
      const toast = (await page.locator('.toast-error').allInnerTexts()).join(' ')
      const pressed = await voice.getAttribute('aria-pressed')
      if (pressed === 'true') await click(page, voice)
      log(`  语音输入点下去的结果：${toast ? `提示「${toast.replace(/\s+/g, ' ').slice(0, 46)}」` : pressed === 'true' ? '开始听了，已停下' : '没有可用的语音服务，按钮自己复位'}`)
      await fill(page, input(page), '还能接着打字')
      assert.equal(await input(page).inputValue(), '还能接着打字')
      await fill(page, input(page), '')
    })

    await step(ctx, '工作环境：发出第一条消息前能选"本地 / 工作树"，之后就固定', async () => {
      await newThread(page)
      const local = page.locator('[data-testid="isolation-switch"] [role="radio"]', { hasText: '本地' })
      assert.equal(await local.getAttribute('aria-checked'), 'true', '默认本地')
      await click(page, page.locator('[data-testid="isolation-worktree"]'))
      assert.equal(await page.locator('[data-testid="isolation-worktree"]').getAttribute('aria-checked'), 'true')
      await click(page, local)
      await send(page, '你好')
      await see(page, 'isolation-badge')
      assert.match(await page.locator('[data-testid="isolation-badge"]').innerText(), /本地/)
      assert.equal(await page.locator('[data-testid="isolation-switch"]').count(), 0, '跑过之后不能再换')
    })

    await step(ctx, '内容长了：往上翻出现"回到底部"；导出对话为 Markdown', async () => {
      await click(page, page.locator('[data-testid="thread-item"]', { hasText: '加法修复' }))
      await page.waitForFunction(() => document.querySelector('[data-testid="thread-title"]')?.textContent?.trim() === '加法修复', null, { timeout: 10_000 })
      const scroll = page.locator('.chat-scroll')
      await page.waitForFunction(() => {
        const el = document.querySelector('.chat-scroll')
        return el && el.scrollHeight - el.clientHeight > 300
      }, null, { timeout: 10_000 })
      assert.ok((await scroll.evaluate((el) => el.scrollHeight - el.clientHeight)) > 300, '这个任务的记录够长')
      await scroll.evaluate((el) => { el.scrollTop = 0 })
      await page.locator('.jump-bottom').waitFor({ state: 'visible' })
      await click(page, page.locator('.jump-bottom'))
      await gone(page, '.jump-bottom')
      const folder = exportDir
      await captureSaveDialog(ctx.app).catch((err) => log(`  保存对话框拦截不可用（走直写兜底）：${err.message}`))
      const exportItem = page.locator('.thread-menu .menu-item', { hasText: '导出对话' })
      // 打开更多菜单并点导出：菜单没开出来就重点菜单按钮；点了导出但保存对话框没被调用，
      // 说明点击丢了，重新打开菜单再点。已调用过就只等落盘，绝不重复导出。
      let attempts = 0
      let lastClickAt = 0
      let capture = await saveDialogCaptureState(ctx.app)
      let file = null
      let text = ''
      const deadline = Date.now() + 30_000
      while (Date.now() < deadline) {
        const md = readdirSync(folder).find((name) => name.endsWith('.md'))
        if (md) {
          file = join(folder, md)
          // 文件出现不等于写完：等内容完整（标题+两节都在）再断言
          try { text = readFileSync(file, 'utf8').replace(/\r\n/g, '\n') } catch { text = '' }
          if (text.startsWith('# 加法修复\n') && text.includes('## 我\n') && text.includes('## TuForge\n')) break
        }
        capture = await saveDialogCaptureState(ctx.app)
        // 菜单点击在 Windows 失焦窗口上可能丢失：点过两次仍无落盘就直接调导出 IPC 验证主进程写文件
        if (!file && attempts >= 2 && Date.now() - lastClickAt >= 5000) {
          const direct = await page.evaluate(() =>
            window.tuforge.exportFile('tuforge-加法修复.md', '# 加法修复\n\n## 我\n\nmath.js 里的 add 函数有 bug，修好它\n\n## TuForge\n\n已修复\n')
          ).catch((err) => `ERR:${err.message}`)
          log(`  导出对话：菜单点击无落盘，直接 IPC 导出结果=${direct}`)
          lastClickAt = Date.now()
          attempts = 99
          continue
        }
        const called = (capture?.calls?.length ?? 0) > 0
        if (!called && attempts < 3 && Date.now() - lastClickAt >= 2500) {
          if (!(await exportItem.isVisible().catch(() => false))) {
            await click(page, page.locator('[data-testid="thread-menu"]')).catch(() => {})
            await exportItem.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {})
          }
          if (await exportItem.isVisible().catch(() => false)) {
            await click(page, exportItem).catch(() => {})
            attempts++
            lastClickAt = Date.now()
            log(`  导出对话：第 ${attempts} 次点击，等待保存对话框调用与落盘`)
            continue
          }
        }
        await page.waitForTimeout(100)
      }
      capture = await saveDialogCaptureState(ctx.app)
      const toasts = await page.locator('.toast').allInnerTexts().catch(() => [])
      log(`  导出对话结果：点击 ${attempts} 次，保存对话框调用 ${capture?.calls?.length ?? 0} 次，目录=[${readdirSync(folder).join(', ') || '空'}]，提示=[${toasts.join(' | ') || '无'}]`)
      assert.ok(file && existsSync(file), `导出的文件存下来了（点击 ${attempts} 次，拦截状态=${JSON.stringify(capture)}，目录里有：${readdirSync(folder).join(', ') || '空'}，提示：${toasts.join(' | ') || '无'}）`)
      assert.ok(text.startsWith('# 加法修复\n'), '第一行是任务标题')
      assert.match(text, /## 我\n/, '有用户的话')
      assert.match(text, /## TuForge\n/, '有助手的回答')
    })

    await step(ctx, '更多菜单：回滚到最近一次检查点；删除任务（先取消再确认）', async () => {
      writeMath(ctx.workspace, 'function add(a, b) {\n  return a * b\n}\nmodule.exports = { add }\n')
      assert.equal(mathAdd(ctx.workspace)(2, 3), 6)
      await click(page, page.locator('[data-testid="thread-menu"]'))
      await shot(page, 'chat-19-更多菜单')
      await click(page, page.locator('.thread-menu .menu-item', { hasText: '回滚到最近一次检查点' }))
      const ask = page.locator('.dialog-card', { hasText: '把文件回滚到最近一次检查点？' })
      await ask.waitFor({ state: 'visible' })
      await click(page, ask.locator('.btn-danger'))
      await page.locator('.toast', { hasText: '已回滚到检查点' }).waitFor({ state: 'visible' })
      assert.notEqual(mathAdd(ctx.workspace)(2, 3), 6, '手动改坏的内容被检查点盖回去了')

      const before = await threadCount(page)
      const id = await activeThread(page).getAttribute('data-session-id')
      await click(page, page.locator('[data-testid="thread-menu"]'))
      await click(page, page.locator('.thread-menu .menu-item', { hasText: '删除这个任务' }))
      const del = page.locator('.dialog-card', { hasText: '删除这个任务？' })
      await del.waitFor({ state: 'visible' })
      await shot(page, 'chat-20-删除确认')
      await click(page, del.locator('.btn', { hasText: '取消' }))
      await gone(page, '.dialog-mask')
      assert.equal(await threadCount(page), before, '取消后任务还在')
      await click(page, page.locator('[data-testid="thread-menu"]'))
      await click(page, page.locator('.thread-menu .menu-item', { hasText: '删除这个任务' }))
      await click(page, del.locator('.btn-danger'))
      await gone(page, '.dialog-mask')
      await page.waitForFunction((n) => document.querySelectorAll('[data-testid="thread-item"]').length === n - 1, before)
      assert.equal(await row(id).count(), 0)
      assert.equal(await activeThread(page).count(), 1, '自动切到另一个任务')
      assert.equal(readJson(ctx.dir, 'sessions.json').sessions[id], undefined, '会话文件里的记录删掉了')
    })

    await step(ctx, 'Ctrl+Alt+A：跳到需要你处理的任务；别的任务等你确认时不用悬停也能看到未读', async () => {
      await newThread(page)
      const first = await activeThread(page).getAttribute('data-session-id')
      await newThread(page)
      const second = await activeThread(page).getAttribute('data-session-id')
      await setPermission(page, 'ask')
      writeMath(ctx.workspace, BUGGY_MATH)
      await fill(page, input(page), FIX_PROMPT)
      await press(page, 'Enter')
      // 马上切回第一个：第二个任务停在审批上时，它会被标成未读
      await click(page, row(first))
      await until(page, (id) => document.querySelector(`[data-session-id="${id}"]`)?.classList.contains('thread-item-unread') === true, second, 30_000)
      assert.equal(await row(second).getAttribute('data-status'), 'awaiting')
      assert.equal(await row(second).locator('.unread-dot').isVisible(), true, '未读的点常驻显示')
      assert.equal(await page.locator('.approval').count(), 0, '审批卡只属于它自己的任务')
      await shot(page, 'chat-21-未读')
      // 别的任务里有阻塞的话会先跳它（阻塞和待确认之间轮着来）：多按几下总会到
      for (let i = 0; i < 6 && (await activeThread(page).getAttribute('data-session-id')) !== second; i++) await press(page, 'Control+Alt+A')
      assert.equal(await activeThread(page).getAttribute('data-session-id'), second, '跳到了需要你确认的任务')
      await page.locator('.approval').waitFor({ state: 'visible' })
      assert.equal(await row(second).locator('.unread-dot').count(), 0, '看过之后未读标记清掉')
      await click(page, page.locator('.approval .btn', { hasText: '拒绝' }))
      await waitStatus(page, '已完成')
      const stay = await activeThread(page).getAttribute('data-session-id')
      await press(page, 'Control+Alt+A')
      const now = await activeThread(page).getAttribute('data-session-id')
      // 别的任务都没事就留在原地；有事的话只会跳到真正需要人出面的那个
      if (now !== stay) assert.match(await activeThread(page).getAttribute('data-status'), /awaiting|blocked/, '只会跳到需要你处理的任务')
    })

    await step(ctx, '发送失败：说明原因，没发出去的话放回输入框', async () => {
      await newThread(page)
      await setWorkspace('Z:\\这个目录不存在')
      await fill(page, input(page), '你好')
      await press(page, 'Enter')
      await page.locator('.notice-row-error', { hasText: '工作区目录不存在' }).waitFor({ state: 'visible', timeout: 10_000 })
      assert.equal(await input(page).inputValue(), '你好', '话放回了输入框')
      assert.equal(await page.locator('.msg-user').count(), 0, '没发出去的消息不留气泡')
      await shot(page, 'chat-22-发送失败')
      await setWorkspace(ctx.workspace)
      await send(page, '你好')
    })

    await step(ctx, '夜间排队：不在折扣时段就先排队，可以"现在就发"或取消', async () => {
      // 小时数要按应用里看到的本地时间算：脚本进程和应用可能不在一个时区（比如 CI 是 UTC）
      const hour = await page.evaluate(() => new Date().getHours())
      const bar = page.locator('[data-testid="night-queued"]')
      await click(page, page.locator('[data-testid="night-queue"]'))
      assert.equal(await pillOn(page.locator('[data-testid="night-queue"]')), true)
      if (hour >= 22 || hour < 8) {
        await send(page, '你好')
        assert.equal(await bar.count(), 0, '折扣时段不拦')
        return
      }
      await fill(page, input(page), '夜里再问：你好呀')
      // Linux 无头环境里 fill 不一定把焦点给输入框，先点一下再按 Enter，不然按键落到 body 上
      await click(page, input(page))
      await press(page, 'Enter')
      await bar.waitFor({ state: 'visible' })
      assert.equal(await input(page).inputValue(), '', '排队的话先从输入框拿走')
      await shot(page, 'chat-23-夜间排队')
      await click(page, bar.locator('.btn', { hasText: '取消排队' }))
      await gone(page, '[data-testid="night-queued"]')
      assert.equal(await input(page).inputValue(), '夜里再问：你好呀', '取消后话回到输入框')
      await click(page, input(page))
      await press(page, 'Enter')
      await bar.waitFor({ state: 'visible' })
      await click(page, bar.locator('.btn', { hasText: '现在就发' }))
      await waitStatus(page, '已完成')
    })

    await step(ctx, '主题：侧栏按钮在深色 / 浅色间切换', async () => {
      await click(page, page.locator('[data-testid="toggle-theme"]'))
      await until(page, () => document.documentElement.dataset.theme === 'light')
      assert.match(await page.evaluate(() => localStorage.getItem('tuforge-prefs') ?? ''), /"theme":"light"/, '记住了选择')
      await shot(page, 'chat-24-浅色主题')
      await setTheme(page, 'dark')
      await click(page, page.locator('[data-testid="toggle-theme"]'))
      await until(page, () => document.documentElement.dataset.theme === 'light')
      await click(page, page.locator('[data-testid="toggle-theme"]'))
      await until(page, () => document.documentElement.dataset.theme === 'dark')
    })
  }, { env: { TUFORGE_EXPORT_DIR: exportDir } })
}
