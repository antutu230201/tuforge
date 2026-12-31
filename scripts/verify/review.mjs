// Review 面板：看改动、逐行批注、按块 / 按文件 / 全部的接受与放弃、提交、推送。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  BUGGY_MATH, FIX_PROMPT, assert, click, drag, fill, git, gone, press, runSection, see, send, shot, step, until, waitStatus
} from '../lib/ui.mjs'

const section = 'review'
/** 一个 12 行的文件，改第 2 行和第 11 行：相隔够远，git 会分成两块 */
const BASE_CALC = `${Array.from({ length: 12 }, (_, i) => `// 第 ${i + 1} 行`).join('\n')}\n`
const CHANGED_CALC = BASE_CALC.replace('// 第 2 行', '// 第 2 行：改了').replace('// 第 11 行', '// 第 11 行：也改了')

export default async function review() {
  await runSection(section, 'Review 改动', async (ctx) => {
    const { page } = ctx
    const ws = ctx.workspace
    const panel = page.locator('[data-testid="side-panel"][data-panel="review"]')
    const file = (name) => page.locator('[data-testid="review-file"]', { hasText: name })
    const scope = async (name) => {
      await click(page, page.locator(`[data-testid="review-scope-${name}"]`))
      await page.locator('.review-busy').waitFor({ state: 'visible', timeout: 1500 }).catch(() => {})
      await page.locator('.review-busy').waitFor({ state: 'detached', timeout: 20_000 }).catch(() => {})
    }
    /** 放弃类操作会先弹确认 */
    const confirmLose = async (text, ok = true) => {
      const card = page.locator('.dialog-card', { hasText: text })
      await card.waitFor({ state: 'visible' })
      await click(page, ok ? card.locator('.btn-danger') : card.locator('.btn', { hasText: '取消' }))
      await gone(page, '.dialog-mask')
    }
    const open = async () => {
      // Ctrl+Shift+G 是开关：面板已经开着时再按会把它关掉。先看在不在，不在才按
      if (!(await panel.count())) {
        await press(page, 'Control+Shift+G')
        await panel.waitFor({ state: 'visible', timeout: 15_000 })
      }
      await click(page, page.locator('[data-testid="review-refresh"]'))
      // 刷新是异步的：先给"忙碌"标记一点出现的时间，再等它消失，不然会读到旧列表
      await page.locator('.review-busy').waitFor({ state: 'visible', timeout: 1500 }).catch(() => {})
      await page.locator('.review-busy').waitFor({ state: 'detached', timeout: 20_000 }).catch(() => {})
    }
    // git 在 Windows 上可能把换行写成 CRLF：比较内容时先统一成 LF
    const read = (name) => readFileSync(join(ws, name), 'utf8').replaceAll('\r\n', '\n')
    const hunks = (name) => file(name).locator('[data-testid="review-hunk"]')

    /** 等某个文件在当前视图里正好显示这么多块（文件不在视图里就一直等） */
    const expectHunks = (name, count) => until(page, ([suffix, want]) => {
      const el = [...document.querySelectorAll('[data-testid="review-file"]')].find((x) => (x.getAttribute('data-path') ?? '').endsWith(suffix))
      return el !== undefined && el.querySelectorAll('[data-testid="review-hunk"]').length === want
    }, [name, count])
    const fileCount = (count) => until(page, (want) => document.querySelectorAll('[data-testid="review-file"]').length === want, count)
    /** 刚才的操作之后要冒出包含这段话的提示；没冒出来就把看到的说出来 */
    const afterAction = async (expected) => {
      const hit = await page.locator('.toast', { hasText: expected }).first().waitFor({ state: 'visible', timeout: 20_000 }).then(() => true, () => false)
      if (!hit) {
        const seen = (await page.locator('.toast').allInnerTexts()).map((text) => text.replace(/\s+/g, ' ').slice(0, 60))
        assert.fail(`提示里没有"${expected}"。看到的是：${seen.join(' ｜ ') || '什么提示都没有'}`)
      }
    }

    await send(page, FIX_PROMPT)
    mkdirSync(join(ws, 'lib'))
    writeFileSync(join(ws, 'lib', 'calc.js'), BASE_CALC)
    // 只提交这一个文件：Agent 改的 math.js 要留在"未暂存"里给后面的步骤用
    git(ws, ['add', 'lib/calc.js'])
    git(ws, ['commit', '-q', '-m', 'add calc'])
    writeFileSync(join(ws, 'lib', 'calc.js'), CHANGED_CALC)

    await step(ctx, '未暂存：Agent 改的和你自己改的文件都在，能看到增删行', async () => {
      await open()
      await scope('unstaged')
      await file('math.js').waitFor({ state: 'visible' })
      assert.equal(await page.locator('[data-testid="review-file"]').count(), 2, '两个文件')
      assert.match(await page.locator('[data-testid="review-counts"]').innerText(), /2 个文件/)
      assert.equal(await hunks('math.js').count(), 1)
      assert.equal(await hunks('calc.js').count(), 2, '相隔远的改动分成两块')
      assert.ok(await page.locator('[data-testid="diff-line"][data-type="add"]').count() >= 3)
      assert.ok(await page.locator('[data-testid="diff-line"][data-type="del"]').count() >= 3)
      await shot(page, 'review-00-未暂存')
    })

    await step(ctx, '逐行批注：点 + 留话，文件头显示条数，能改也能删', async () => {
      await open()
      await click(page, file('calc.js').locator('[data-testid="diff-line"][data-type="add"] [data-testid="diff-comment"]').first())
      await see(page, 'note-editor')
      await fill(page, page.locator('[data-testid="note-input"]'), '这里要判空')
      await click(page, page.locator('[data-testid="note-save"]'))
      await gone(page, '[data-testid="note-editor"]')
      assert.equal(await file('calc.js').locator('.diff-line-noted').count(), 1, '这一行标成有批注')
      assert.match(await file('calc.js').locator('.review-note-count').innerText(), /1/)
      assert.match(await page.locator('[data-testid="review-send"]').innerText(), /1 条批注/)
      await shot(page, 'review-01-批注')
      // 点有批注的那一行：改。清空 = 删
      await click(page, file('calc.js').locator('.diff-line-noted [data-testid="diff-comment"]'))
      assert.equal(await page.locator('[data-testid="note-input"]').inputValue(), '这里要判空', '原来的话填回去')
      await fill(page, page.locator('[data-testid="note-input"]'), '')
      await click(page, page.locator('[data-testid="note-save"]'))
      assert.equal(await page.locator('[data-testid="review-send"]').count(), 0, '批注删干净了')
    })

    await step(ctx, '按块接受：点"接受"进暂存区，在"已暂存"里能取消回来', async () => {
      await open()
      await click(page, hunks('calc.js').first().locator('[data-testid="review-stage-hunk"]'))
      await expectHunks('calc.js', 1)
      await scope('staged')
      await file('calc.js').waitFor({ state: 'visible' })
      assert.equal(await hunks('calc.js').count(), 1, '只暂存了那一块')
      assert.equal(await file('math.js').count(), 0)
      assert.equal(await page.locator('[data-testid="review-revert-all"]').count(), 0, '已暂存视图里是"取消暂存"而不是"全部放弃"')
      await shot(page, 'review-02-已暂存')
      await click(page, hunks('calc.js').first().locator('[data-testid="review-unstage-hunk"]'))
      await see(page, 'review-empty')
      await scope('unstaged')
      await file('calc.js').waitFor({ state: 'visible' })
      assert.equal(await hunks('calc.js').count(), 2, '取消暂存后两块都回来了')
    })

    await step(ctx, '按文件暂存、全部暂存、全部取消暂存', async () => {
      await open()
      await click(page, file('calc.js').locator('[data-testid="review-stage-file"]'))
      await fileCount(1)
      assert.equal(await file('math.js').count(), 1, '另一个文件还在未暂存里')
      await click(page, page.locator('[data-testid="review-stage-all"]'))
      await see(page, 'review-empty')
      await scope('staged')
      await fileCount(2)
      await click(page, page.locator('[data-testid="review-unstage-all"]'))
      await see(page, 'review-empty')
      await scope('unstaged')
      await fileCount(2)
    })

    await step(ctx, '放弃：一块、一个文件、全部，都有确认；放弃后文件真的恢复', async () => {
      await open()
      await click(page, hunks('calc.js').first().locator('[data-testid="review-revert-hunk"]'))
      await confirmLose('放弃这块改动', false)
      assert.equal(await hunks('calc.js').count(), 2, '取消后什么都没变')
      await click(page, hunks('calc.js').first().locator('[data-testid="review-revert-hunk"]'))
      await confirmLose('放弃这块改动')
      await expectHunks('calc.js', 1)
      assert.equal(read('lib/calc.js'), BASE_CALC.replace('// 第 11 行', '// 第 11 行：也改了'), '只撤掉了那一块')
      await click(page, file('math.js').locator('[data-testid="review-revert-file"]'))
      await confirmLose('全部改动')
      await fileCount(1)
      assert.equal(read('math.js'), BUGGY_MATH, 'math.js 恢复成改动前')
      await click(page, page.locator('[data-testid="review-revert-all"]'))
      await confirmLose('放弃所有未提交的改动')
      await see(page, 'review-empty')
      assert.equal(read('lib/calc.js'), BASE_CALC)
      assert.equal(git(ws, ['status', '--porcelain']).trim(), '', '工作区干净了')
    })

    await step(ctx, '把批注发给 Agent：当成一条消息发到任务里，Agent 逐条处理', async () => {
      writeFileSync(join(ws, 'lib', 'calc.js'), CHANGED_CALC)
      await open()
      await click(page, file('calc.js').locator('[data-testid="diff-line"][data-type="add"] [data-testid="diff-comment"]').first())
      await fill(page, page.locator('[data-testid="note-input"]'), '这一行补个说明')
      await press(page, 'Control+Enter')
      await gone(page, '[data-testid="note-editor"]')
      await click(page, page.locator('[data-testid="review-send-notes"]'))
      await page.locator('.toast', { hasText: '已把 1 条批注发给 Agent' }).waitFor({ state: 'visible' })
      assert.match(await page.locator('.msg-user').last().innerText(), /留了 1 条批注[\s\S]*calc\.js:\d+ —— 这一行补个说明/)
      // 先等这一轮开跑再等它结束，不然会读到你点之前那个"已完成"
      await waitStatus(page, '运行中', 10_000)
      await waitStatus(page, '已完成', 40_000)
      assert.equal(await page.locator('[data-testid="review-send"]').count(), 0, '发出去之后批注清空')
    })

    await step(ctx, '提交：写提交信息，提交后进入提交列表；没有上游的分支如实说明', async () => {
      await send(page, FIX_PROMPT)
      await open()
      await scope('unstaged')
      await click(page, page.locator('[data-testid="review-stage-all"]'))
      await see(page, 'review-empty')
      assert.equal(await page.locator('[data-testid="review-commit"]').isDisabled(), true, '没写提交信息不能提交')
      await fill(page, page.locator('[data-testid="review-commit-message"]'), 'feat: 修复加法并调整注释')
      await click(page, page.locator('[data-testid="review-commit"]'))
      await afterAction('已提交')
      assert.equal(git(ws, ['log', '-1', '--format=%s']), 'feat: 修复加法并调整注释')
      // 提示是提交一完成就冒出来的，列表要等面板重新拉完才更新：等这次提交出现在第一行
      await page.locator('[data-testid="review-commits"] .review-commit-row').first().filter({ hasText: 'feat: 修复加法并调整注释' })
        .waitFor({ state: 'visible', timeout: 15_000 }).catch(async () => {
          const seen = (await page.locator('[data-testid="review-commits"] .review-commit-row').allInnerTexts()).map((text) => text.replace(/\s+/g, ' ').slice(0, 60))
          assert.fail(`提交列表的第一行不是这次的提交。看到的是：${seen.join(' ｜ ') || '列表是空的'}`)
        })
      assert.equal(git(ws, ['rev-list', '--count', 'HEAD']).trim(), '3', '演示仓库原有 2 个提交，加上这次')
      // 本地分支没有上游、也不是工作树：如实说明没有可比的基点
      await scope('branch')
      await page.locator('[data-testid="review-error"], .review-muted').filter({ hasText: '没有可对比的基点' }).waitFor({ state: 'visible' })
      assert.equal(await page.locator('[data-testid="review-stage-all"]').count(), 0, '分支视图只读，没有暂存按钮')
      await shot(page, 'review-03-分支视图')
    })

    await step(ctx, '推送：没有配置远程仓库时说明失败原因', async () => {
      await open()
      await click(page, page.locator('[data-testid="review-push"]'))
      const card = page.locator('.dialog-card', { hasText: '推送到远程仓库' })
      await card.waitFor({ state: 'visible' })
      await shot(page, 'review-04-推送确认')
      await click(page, card.locator('.btn-primary'))
      await page.locator('.toast-error').waitFor({ state: 'visible', timeout: 30_000 })
      assert.ok((await page.locator('.toast-error').innerText()).length > 4, '给出了失败原因')
    })

    await step(ctx, '文件能折叠再展开；拖分隔条改宽度', async () => {
      // 上一格提交掉了 calc.js 的旧改动，这次改别的行（两处离得够远，才是两块）
      const AGAIN = CHANGED_CALC.replace('// 第 3 行', '// 第 3 行：又改了').replace('// 第 11 行', '// 第 11 行：又改了')
      writeFileSync(join(ws, 'lib', 'calc.js'), AGAIN)
      await open()
      await scope('unstaged')
      await file('calc.js').waitFor({ state: 'visible' })
      await click(page, file('calc.js').locator('.review-file-toggle'))
      assert.match(await file('calc.js').innerText(), /点开查看/)
      assert.equal(await hunks('calc.js').count(), 0)
      await click(page, file('calc.js').locator('.review-expand'))
      await expectHunks('calc.js', 2)
      const before = await panel.evaluate((el) => el.getBoundingClientRect().width)
      const bar = await page.locator('.panel-resizer').boundingBox()
      await drag(page, { x: bar.x + bar.width / 2, y: bar.y + 200 }, { x: bar.x - 80, y: bar.y + 200 })
      assert.ok((await panel.evaluate((el) => el.getBoundingClientRect().width)) > before + 40)
    })
  })
}
