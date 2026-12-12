// 工作树隔离：在独立分支里干活、提交、合并回主分支、清理；初始化命令、带入未提交的改动。
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  FIX_PROMPT, activeThread, assert, bodyText, click, fill, git, gone, mathAdd, newThread, pageSession, press, runSection, shot,
  step, until, waitJson
} from '../lib/ui.mjs'

const section = 'worktree'
const SETUP = 'node -e "require(\'fs\').writeFileSync(\'setup-done.txt\',\'ok\');console.log(\'setup ok\')"'

export default async function worktree() {
  await runSection(section, '工作树隔离', async (ctx) => {
    const { page } = ctx
    const ws = ctx.workspace
    const panel = page.locator('[data-testid="side-panel"][data-panel="review"]')
    const openWorktreeSettings = async () => {
      await press(page, 'Control+Comma')
      await click(page, page.locator('[data-testid="settings-tab-worktree"]'))
    }
    /** "创建工作树后执行的命令" */
    const setSetup = async (value) => {
      await openWorktreeSettings()
      const box = page.locator('[data-testid="settings-worktree-setup"]')
      await fill(page, box, value)
      await box.blur()
      await waitJson(ctx.dir, 'settings.json', (s) => (s.worktreeSetup ?? '') === value)
      await press(page, 'Escape')
    }
    /** "带入未提交的改动"开关 */
    const setCarry = async (on) => {
      await openWorktreeSettings()
      const toggle = page.locator('[role="switch"][aria-label="带入未提交的改动"]')
      if ((await toggle.getAttribute('aria-checked')) !== String(on)) await click(page, toggle)
      await waitJson(ctx.dir, 'settings.json', (s) => Boolean(s.worktreeCarryChanges) === on)
      await press(page, 'Escape')
    }
    const meta = async () => (await pageSession(ctx)).meta
    /** 新开一个工作树任务并说句话 */
    const startWorktreeThread = async () => {
      await newThread(page)
      await click(page, page.locator('[data-testid="isolation-worktree"]'))
      await fill(page, page.locator('[data-testid="composer-input"]'), '你好')
      await press(page, 'Enter')
      await page.locator('.thread-item-active[data-status="done"]').waitFor({ state: 'visible', timeout: 40_000 })
    }

    await step(ctx, '新任务选"工作树"：在独立分支里改，主项目目录完全不受影响', async () => {
      await click(page, page.locator('[data-testid="isolation-worktree"]'))
      await fill(page, page.locator('[data-testid="composer-input"]'), FIX_PROMPT)
      await press(page, 'Enter')
      await page.locator('.thread-item-active[data-status="done"]').waitFor({ state: 'visible', timeout: 60_000 })
      assert.match(await bodyText(page), /已创建独立工作树：分支 tuforge\/[^\n（]+（基于 main）/)
      assert.match(await page.locator('[data-testid="isolation-badge"]').innerText(), /工作树/)
      assert.match(await page.locator('[data-testid="env-chip"]').innerText(), /tuforge\//)
      assert.match(await activeThread(page).innerText(), /工作树/, '侧栏标出"工作树"')
      assert.equal(mathAdd(ws)(2, 3), -1, '主目录里的 math.js 没被碰')
      assert.equal(git(ws, ['status', '--porcelain']).trim(), '', '主目录是干净的')
      const info = (await meta()).worktree
      assert.equal(info.base, 'main')
      assert.ok(info.path.toLowerCase().startsWith(ctx.dir.toLowerCase()), '工作树放在应用数据目录下，不在项目里')
      assert.equal(mathAdd(info.path)(2, 3), 5, '工作树里的 math.js 修好了')
      assert.match(git(ws, ['worktree', 'list']).replaceAll('\\', '/'), /tuforge\//, 'git 认得这个工作树')
      await shot(page, 'worktree-00-工作树任务')
    })

    await step(ctx, '顶栏环境菜单：说明是独立工作树，能打开主项目目录、直接去看改动', async () => {
      await click(page, page.locator('[data-testid="env-chip"]'))
      await page.locator('.env-menu').waitFor({ state: 'visible' })
      assert.match(await page.locator('.env-menu').innerText(), /独立工作树[\s\S]*打开主项目目录[\s\S]*查看这个任务改了什么/)
      await shot(page, 'worktree-01-环境菜单')
      await click(page, page.locator('.env-menu .menu-item', { hasText: '查看这个任务改了什么' }))
      await panel.waitFor({ state: 'visible' })
      assert.equal(await page.locator('[data-testid="review-worktree"]').count(), 1, 'Review 里多出工作树一栏')
      assert.match(await page.locator('[data-testid="review-worktree"]').innerText(), /分支 tuforge\//)
      await until(page, () => document.querySelector('[data-testid="review-merge"]')?.disabled === true, undefined, 10_000)
      assert.match(await page.locator('[data-testid="review-worktree"]').innerText(), /1 个文件没提交/)
    })

    await step(ctx, '在 Review 里提交，然后合并回主分支：主目录拿到改动', async () => {
      await press(page, 'Control+Shift+G')
      await panel.waitFor({ state: 'visible' })
      await click(page, page.locator('[data-testid="review-stage-all"]'))
      await fill(page, page.locator('[data-testid="review-commit-message"]'), 'fix: 工作树里修复加法')
      await click(page, page.locator('[data-testid="review-commit"]'))
      // 提交完成了没有：看提示，再看 git
      const hit = await page.locator('.toast', { hasText: '已提交' }).first().waitFor({ state: 'visible', timeout: 20_000 }).then(() => true, () => false)
      if (!hit) {
        const seen = (await page.locator('.toast').allInnerTexts()).map((text) => text.replace(/\s+/g, ' ').slice(0, 60))
        assert.fail(`提示里没有"已提交"。看到的是：${seen.join(' ｜ ') || '什么提示都没有'}`)
      }
      const info = (await meta()).worktree
      assert.equal(git(info.path, ['log', '-1', '--format=%s']), 'fix: 工作树里修复加法', '提交信息原样进了 git')
      assert.equal(git(info.path, ['status', '--porcelain']).trim(), '', '工作树里没有未提交的改动了')
      assert.equal(mathAdd(ws)(2, 3), -1, '提交只在工作树的分支上，主目录还没变')
      // 提交完"合并"按钮要自己亮起来，不用等下一轮任务
      await until(page, () => document.querySelector('[data-testid="review-merge"]')?.disabled === false, undefined, 10_000)
      const errorToast = page.locator('.toast-error').waitFor({ state: 'visible', timeout: 12_000 }).then(() => page.locator('.toast-error').first().innerText(), () => null)
      await click(page, page.locator('[data-testid="review-merge"]'))
      const card = page.locator('.dialog-card', { hasText: '合并回主分支' })
      await card.waitFor({ state: 'visible', timeout: 10_000 }).catch(async () => {
        const heard = await errorToast
        throw new Error(`合并的确认框没有出现。${heard ? `这期间的出错提示是：「${heard}」` : '这期间也没有出错提示'}`)
      })
      await shot(page, 'worktree-02-合并确认')
      await click(page, card.locator('.btn-primary'))
      await page.locator('.toast', { hasText: '已合并到 main' }).waitFor({ state: 'visible', timeout: 20_000 })
      assert.equal(mathAdd(ws)(2, 3), 5, '主目录里的 math.js 修好了')
      assert.equal(git(ws, ['log', '-1', '--format=%s']), 'fix: 工作树里修复加法')
      assert.equal(git(ws, ['status', '--porcelain']).trim(), '', '合并是干净的')
      await until(page, () => /改动都已经合并了/.test(document.querySelector('[data-testid="review-worktree"]')?.textContent ?? ''), undefined, 10_000)
      await shot(page, 'worktree-03-已合并')
    })

    await step(ctx, '清理工作树：目录和已合并的分支一起删掉，任务回到本地模式', async () => {
      await press(page, 'Control+Shift+G')
      await panel.waitFor({ state: 'visible' })
      const info = (await meta()).worktree
      await click(page, page.locator('[data-testid="review-clean-worktree"]'))
      const card = page.locator('.dialog-card', { hasText: '清理这个工作树' })
      await card.waitFor({ state: 'visible' })
      assert.match(await card.innerText(), /分支上的提交都已经合并/)
      await click(page, card.locator('.btn-danger'))
      await page.locator('.toast', { hasText: '工作树已清理' }).waitFor({ state: 'visible', timeout: 20_000 })
      await until(page, () => /本地/.test(document.querySelector('[data-testid="isolation-badge"]')?.textContent ?? ''))
      assert.equal(await page.locator('[data-testid="review-worktree"]').count(), 0, '工作树一栏消失')
      assert.equal(existsSync(info.path), false, '工作树目录删掉了')
      assert.equal(git(ws, ['branch', '--list', info.branch]).trim(), '', '已合并的分支删掉了')
      assert.doesNotMatch(await activeThread(page).innerText(), /工作树/)
      assert.equal(mathAdd(ws)(2, 3), 5, '合并进主目录的改动还在')
      await shot(page, 'worktree-04-清理后')
    })

    await step(ctx, '工作树设置：新建后自动执行初始化命令（只在工作树里跑）', async () => {
      await setSetup(SETUP)
      await startWorktreeThread()
      assert.match(await bodyText(page), /工作树初始化完成：/)
      const info = (await meta()).worktree
      assert.equal(readFileSync(join(info.path, 'setup-done.txt'), 'utf8'), 'ok', '命令在工作树里执行了')
      assert.equal(existsSync(join(ws, 'setup-done.txt')), false, '主目录里没有')
      await setSetup('')
      await shot(page, 'worktree-05-初始化命令')
    })

    await step(ctx, '带入未提交的改动：你手上没提交的文件也在工作树里', async () => {
      writeFileSync(join(ws, 'wip.txt'), '手上的改动\n')
      await setCarry(true)
      await startWorktreeThread()
      const info = (await meta()).worktree
      assert.equal(readFileSync(join(info.path, 'wip.txt'), 'utf8'), '手上的改动\n', '未提交的文件带进了工作树')
      assert.equal(readFileSync(join(ws, 'wip.txt'), 'utf8'), '手上的改动\n', '主目录里的原样没动')
      assert.match(git(info.path, ['status', '--porcelain']), /wip\.txt/, '带进来的改动在工作树里保持"未提交"')
      await setCarry(false)
    })
  })
}
