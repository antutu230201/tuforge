// git worktree 隔离：真实仓库里验证创建、复用、重建、带入改动、合并、删除
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tempDir, initRepo, write, read, commitAll, gitOut, cleanup } from './helpers.mjs'
import { createWorktree, removeWorktree, listWorktrees, dirtyCount, unmergedCount, slugify } from '../src/agent/worktree.ts'

const same = (a, b) => resolve(a).toLowerCase() === resolve(b).toLowerCase()

function setup(t, { commit = true } = {}) {
  const dir = initRepo(tempDir())
  const root = tempDir('tuforge-worktrees-')
  t.after(async () => {
    await cleanup(dir)
    await cleanup(root)
  })
  write(dir, 'app.js', 'v1\n')
  if (commit) commitAll(dir, 'init')
  return { dir, root }
}

test('创建工作树：独立分支、独立目录，主检出不受影响', async (t) => {
  const { dir, root } = setup(t)
  write(dir, 'wip.txt', '主检出的未提交改动\n')

  const { worktree, warnings } = await createWorktree(dir, root, { name: 'abc123-fix', base: 'main' })
  assert.deepEqual(warnings, [])
  assert.ok(same(worktree.root, dir))
  assert.equal(worktree.branch, 'tuforge/abc123-fix')
  assert.equal(worktree.base, 'main')
  assert.ok(worktree.path.startsWith(root), '工作树建在指定的根目录下，不污染项目')
  assert.equal(read(worktree.path, 'app.js'), 'v1\n')
  assert.equal(existsSync(join(worktree.path, 'wip.txt')), false, '默认不带入未提交改动')
  assert.equal(gitOut(worktree.path, ['rev-parse', '--abbrev-ref', 'HEAD']).trim(), 'tuforge/abc123-fix')
  assert.equal(gitOut(dir, ['rev-parse', '--abbrev-ref', 'HEAD']).trim(), 'main', '主检出还停在 main')

  write(worktree.path, 'app.js', 'v2-from-worktree\n')
  assert.equal(read(dir, 'app.js'), 'v1\n', '工作树里的改动不影响主检出')
  assert.equal(await dirtyCount(worktree.path), 1)
  assert.equal(await dirtyCount(dir), 1, '主检出只有它自己的 wip.txt')
})

test('同名工作树复用：不会重复创建，之前的改动还在', async (t) => {
  const { dir, root } = setup(t)
  const first = await createWorktree(dir, root, { name: 'reuse' })
  write(first.worktree.path, 'app.js', 'edited\n')
  const second = await createWorktree(dir, root, { name: 'reuse' })
  assert.equal(second.worktree.path, first.worktree.path)
  assert.equal(read(second.worktree.path, 'app.js'), 'edited\n')
  assert.equal((await listWorktrees(dir)).length, 2, '主检出 + 一个工作树')
})

test('目录被手动删掉后：从分支重建，已提交的内容还在', async (t) => {
  const { dir, root } = setup(t)
  const first = await createWorktree(dir, root, { name: 'rebuild' })
  write(first.worktree.path, 'app.js', 'committed in worktree\n')
  commitAll(first.worktree.path, 'work in worktree')
  rmSync(first.worktree.path, { recursive: true, force: true })

  const second = await createWorktree(dir, root, { name: 'rebuild' })
  assert.equal(second.warnings.length, 1, '明确告诉用户工作树被重建过')
  assert.equal(read(second.worktree.path, 'app.js'), 'committed in worktree\n')
  assert.equal(read(dir, 'app.js'), 'v1\n', '主检出没被碰')
})

test('带入未提交改动：已跟踪的用 git apply，未跟踪的复制过去', async (t) => {
  const { dir, root } = setup(t)
  write(dir, 'app.js', 'v1-with-wip\n')
  write(dir, 'notes/draft.md', 'draft\n')
  const { worktree, warnings } = await createWorktree(dir, root, { name: 'carry', carryChanges: true })
  assert.deepEqual(warnings, [])
  assert.equal(read(worktree.path, 'app.js'), 'v1-with-wip\n')
  assert.equal(read(worktree.path, 'notes/draft.md'), 'draft\n')
  assert.equal(await dirtyCount(worktree.path), 2, '这些改动在工作树里是未提交状态')
})

test('初始化命令：在工作树目录里执行，输出返回', async (t) => {
  const { dir, root } = setup(t)
  const result = await createWorktree(dir, root, {
    name: 'setup',
    setupCommand: 'node -e "require(\'fs\').writeFileSync(\'setup.txt\', \'installed\'); console.log(\'setup done\')"'
  })
  assert.equal(read(result.worktree.path, 'setup.txt'), 'installed')
  assert.match(result.setupOutput, /setup done/)
})

test('初始化命令失败：报错里带输出', async (t) => {
  const { dir, root } = setup(t)
  await assert.rejects(
    createWorktree(dir, root, { name: 'setupfail', setupCommand: 'node -e "console.error(\'boom\'); process.exit(1)"' }),
    /工作树初始化命令失败[\s\S]*boom/
  )
})

test('不是 Git 仓库、或仓库还没有提交：给出明确原因', async (t) => {
  const dir = tempDir()
  const root = tempDir('tuforge-worktrees-')
  t.after(async () => {
    await cleanup(dir)
    await cleanup(root)
  })
  write(dir, 'a.txt', 'a\n')
  await assert.rejects(createWorktree(dir, root, { name: 'x' }), /不是 Git 仓库/)

  initRepo(dir)
  await assert.rejects(createWorktree(dir, root, { name: 'x' }), /还没有任何提交/)
})

test('合并回主分支，然后删除工作树和分支', async (t) => {
  const { dir, root } = setup(t)
  const { worktree } = await createWorktree(dir, root, { name: 'merge-me', base: 'main' })
  write(worktree.path, 'feature.txt', 'from worktree\n')
  commitAll(worktree.path, 'add feature')
  assert.equal(await unmergedCount(dir, 'tuforge/merge-me', 'main'), 1, '有一个没合并的提交')

  gitOut(dir, ['merge', '--no-edit', 'tuforge/merge-me'])
  assert.equal(read(dir, 'feature.txt'), 'from worktree\n')
  assert.equal(await unmergedCount(dir, 'tuforge/merge-me', 'main'), 0, '合并后没有未合并的提交')

  await removeWorktree(dir, worktree.path, worktree.branch, true)
  assert.equal(existsSync(worktree.path), false)
  assert.equal((await listWorktrees(dir)).length, 1)
  assert.ok(!gitOut(dir, ['branch', '--format=%(refname:short)']).includes('tuforge/merge-me'), '分支也删了')
})

test('工作树名字：保留中文，特殊字符换成连字符', () => {
  assert.equal(slugify('修复登录 bug'), '修复登录-bug')
  assert.equal(slugify('Fix login API!!'), 'Fix-login-API')
  assert.equal(slugify('修复登录'), '修复登录', '纯中文标题不会全都变成 task')
  assert.equal(slugify('  /// ??? '), 'task')
  assert.equal(Array.from(slugify('修'.repeat(80))).length, 24)
  assert.equal(slugify('タスク1 🚀 ok'), 'タスク1-ok', 'emoji 被去掉，其它文字保留')
})
