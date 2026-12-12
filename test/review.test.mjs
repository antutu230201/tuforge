// Review 的 git 操作：真实仓库里验证按块/按文件的 暂存、取消暂存、还原、提交
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { tempDir, initRepo, write, read, commitAll, gitOut, stagedContent, isStaged, cleanup } from './helpers.mjs'
import {
  getReviewDiff, stageHunk, unstageHunk, revertHunk, revertStagedHunk,
  stageFile, unstageFile, revertFile, stageAll, unstageAll, revertAll, commit, removeLines
} from '../src/agent/review.ts'

const lines = (n, from = 1) => Array.from({ length: n }, (_, i) => `line ${from + i}`).join('\n') + '\n'
const change = (dir, rel, edits) => {
  const rows = read(dir, rel).split('\n')
  for (const [index, text] of Object.entries(edits)) rows[Number(index)] = text
  write(dir, rel, rows.join('\n'))
}
const fileOf = (files, path) => {
  const file = files.find((f) => f.path === path)
  assert.ok(file, `diff 里应该有 ${path}`)
  return file
}

function setup(t) {
  const dir = initRepo(tempDir())
  t.after(() => cleanup(dir))
  return dir
}

test('按块暂存：只暂存第二个块，第一个块仍是未暂存', async (t) => {
  const dir = setup(t)
  write(dir, 'a.txt', lines(40))
  commitAll(dir, 'init')
  change(dir, 'a.txt', { 4: 'CHANGED-5', 34: 'CHANGED-35' })

  const { files } = await getReviewDiff(dir, 'unstaged')
  const file = fileOf(files, 'a.txt')
  assert.equal(file.hunks.length, 2)
  assert.equal(file.additions, 2)
  assert.equal(file.deletions, 2)
  await stageHunk(dir, 'a.txt', file.hunks[1].id)

  const staged = await stagedContent(dir, 'a.txt')
  assert.match(staged, /CHANGED-35/)
  assert.doesNotMatch(staged, /CHANGED-5/)
  assert.equal(fileOf((await getReviewDiff(dir, 'staged')).files, 'a.txt').hunks.length, 1)
  assert.equal(fileOf((await getReviewDiff(dir, 'unstaged')).files, 'a.txt').hunks.length, 1)
})

test('按块还原：只还原第一个块，第二个改动保留；还原前有备份', async (t) => {
  const dir = setup(t)
  const backupDir = join(dir, '..', `backup-${Date.now()}`)
  t.after(() => cleanup(backupDir))
  write(dir, 'a.txt', lines(40))
  commitAll(dir, 'init')
  change(dir, 'a.txt', { 4: 'CHANGED-5', 34: 'CHANGED-35' })

  const file = fileOf((await getReviewDiff(dir, 'unstaged')).files, 'a.txt')
  await revertHunk(dir, 'a.txt', file.hunks[0].id, backupDir)

  const rows = read(dir, 'a.txt').split('\n')
  assert.equal(rows[4], 'line 5', '第一个块被还原')
  assert.equal(rows[34], 'CHANGED-35', '第二个块不受影响')
  assert.equal(gitOut(dir, ['diff', '--cached']).trim(), '', '还原不动 index')
  const backups = []
  const walk = (d) => { for (const name of readdirSync(d)) { const p = join(d, name); if (name === 'a.txt') backups.push(p); else walk(p) } }
  walk(backupDir)
  assert.equal(backups.length, 1, '还原前备份到检查点目录')
  assert.match(readFileSync(backups[0], 'utf8'), /CHANGED-5/)
})

test('块已经变了就拒绝操作', async (t) => {
  const dir = setup(t)
  write(dir, 'a.txt', lines(40))
  commitAll(dir, 'init')
  change(dir, 'a.txt', { 4: 'CHANGED-5' })
  const before = fileOf((await getReviewDiff(dir, 'unstaged')).files, 'a.txt')
  change(dir, 'a.txt', { 4: 'SOMETHING-ELSE' })
  await assert.rejects(stageHunk(dir, 'a.txt', before.hunks[0].id), /已经变了/)
})

test('取消暂存：只撤掉第二个块', async (t) => {
  const dir = setup(t)
  write(dir, 'a.txt', lines(40))
  commitAll(dir, 'init')
  change(dir, 'a.txt', { 4: 'CHANGED-5', 34: 'CHANGED-35' })
  await stageAll(dir)

  const file = fileOf((await getReviewDiff(dir, 'staged')).files, 'a.txt')
  await unstageHunk(dir, 'a.txt', file.hunks[1].id)

  const staged = await stagedContent(dir, 'a.txt')
  assert.match(staged, /CHANGED-5/)
  assert.doesNotMatch(staged, /CHANGED-35/)
  assert.match(read(dir, 'a.txt'), /CHANGED-35/, '工作区不动')
})

test('放弃已暂存的块：index 和工作区一起撤回', async (t) => {
  const dir = setup(t)
  write(dir, 'a.txt', lines(40))
  commitAll(dir, 'init')
  change(dir, 'a.txt', { 4: 'CHANGED-5', 34: 'CHANGED-35' })
  await stageAll(dir)

  const file = fileOf((await getReviewDiff(dir, 'staged')).files, 'a.txt')
  await revertStagedHunk(dir, 'a.txt', file.hunks[1].id)

  const rows = read(dir, 'a.txt').split('\n')
  assert.equal(rows[34], 'line 35', '工作区还原')
  assert.doesNotMatch(await stagedContent(dir, 'a.txt'), /CHANGED-35/, 'index 也撤回')
  assert.match(await stagedContent(dir, 'a.txt'), /CHANGED-5/, '另一个块保持已暂存')
})

test('未跟踪的新文件：不动 index 就能按块暂存、按块还原', async (t) => {
  const dir = setup(t)
  write(dir, 'keep.txt', 'keep\n')
  commitAll(dir, 'init')
  write(dir, 'new.js', lines(30))

  const { files } = await getReviewDiff(dir, 'unstaged')
  const file = fileOf(files, 'new.js')
  assert.equal(file.untracked, true)
  assert.equal(file.status, 'A')
  assert.equal(file.hunks.length, 3, '30 行按每块 12 行分成 3 块')
  assert.equal(file.additions, 30)

  await stageHunk(dir, 'new.js', file.hunks[0].id)
  assert.equal(isStaged(dir, 'new.js'), true)
  assert.equal(await stagedContent(dir, 'new.js'), lines(12), 'index 里只有第一块')
  assert.equal(read(dir, 'new.js'), lines(30), '工作区没变')

  // 进了 index 之后，剩下的部分按 git 原生 diff 显示（上下文会合并成一块）；每次操作都重新取 diff
  const rest = fileOf((await getReviewDiff(dir, 'unstaged')).files, 'new.js')
  assert.equal(rest.untracked, false)
  assert.equal(rest.hunks.length, 1)
  await revertHunk(dir, 'new.js', rest.hunks[0].id)
  assert.equal(read(dir, 'new.js'), lines(12), '工作区剩下已暂存的那部分')
  assert.equal(await stagedContent(dir, 'new.js'), lines(12), 'index 不变')
  assert.equal(gitOut(dir, ['diff']).trim(), '', '工作区和 index 一致')
})

test('未跟踪的新文件：还没进 index 时按块还原，不碰 index', async (t) => {
  const dir = setup(t)
  write(dir, 'new.js', lines(30))
  const file = fileOf((await getReviewDiff(dir, 'unstaged')).files, 'new.js')
  assert.equal(file.untracked, true)
  assert.equal(file.hunks.length, 3, '30 行按每块 12 行分成 3 块')
  assert.equal(file.additions, 30)

  await revertHunk(dir, 'new.js', file.hunks[2].id)
  assert.equal(read(dir, 'new.js'), lines(24), '工作区删掉第三块')
  assert.equal(isStaged(dir, 'new.js'), false, '还原不动 index')

  // 块 ID 只看块自身内容：别的块变了，这一块的 ID 仍然有效
  await stageHunk(dir, 'new.js', file.hunks[0].id)
  assert.equal(await stagedContent(dir, 'new.js'), lines(12))
  assert.equal(read(dir, 'new.js'), lines(24))
})

test('删除的文件：diff 标成 D，还原后文件回来', async (t) => {
  const dir = setup(t)
  write(dir, 'gone.txt', lines(5))
  write(dir, 'stay.txt', 'stay\n')
  commitAll(dir, 'init')
  rmSync(join(dir, 'gone.txt'))

  const file = fileOf((await getReviewDiff(dir, 'unstaged')).files, 'gone.txt')
  assert.equal(file.status, 'D')
  await revertHunk(dir, 'gone.txt', file.hunks[0].id)
  assert.equal(read(dir, 'gone.txt'), lines(5))
})

test('文件级操作：暂存、取消暂存、还原（已跟踪和新文件）', async (t) => {
  const dir = setup(t)
  write(dir, 'a.txt', lines(5))
  commitAll(dir, 'init')
  change(dir, 'a.txt', { 0: 'CHANGED' })
  write(dir, 'new.txt', 'brand new\n')

  await stageFile(dir, 'a.txt')
  await stageFile(dir, 'new.txt')
  assert.equal((await getReviewDiff(dir, 'staged')).files.length, 2)
  assert.equal((await getReviewDiff(dir, 'unstaged')).files.length, 0)

  await unstageFile(dir, 'new.txt')
  assert.equal(isStaged(dir, 'new.txt'), false)
  assert.equal((await getReviewDiff(dir, 'unstaged')).files.length, 1, '新文件回到未暂存视图')

  await revertFile(dir, 'a.txt')
  assert.equal(read(dir, 'a.txt'), lines(5), '已跟踪文件恢复成 HEAD')
  await revertFile(dir, 'new.txt')
  assert.equal(existsSync(join(dir, 'new.txt')), false, '新文件被删除')
  assert.equal(gitOut(dir, ['status', '--porcelain']).trim(), '', '工作区干净')
})

test('全部还原：已跟踪的恢复、新文件删除，且有备份', async (t) => {
  const dir = setup(t)
  const backupDir = join(dir, '..', `backup-${Date.now()}`)
  t.after(() => cleanup(backupDir))
  write(dir, 'a.txt', lines(5))
  commitAll(dir, 'init')
  change(dir, 'a.txt', { 0: 'CHANGED' })
  write(dir, 'new.txt', 'to be removed\n')

  await revertAll(dir, backupDir)
  assert.equal(read(dir, 'a.txt'), lines(5))
  assert.equal(existsSync(join(dir, 'new.txt')), false)
  assert.ok(existsSync(join(backupDir)), '备份目录已创建')
})

test('空仓库（没有任何提交）：暂存、取消暂存、还原、首次提交都能用', async (t) => {
  const dir = setup(t)
  write(dir, 'a.txt', lines(20))
  write(dir, 'b.txt', 'b\n')

  const file = fileOf((await getReviewDiff(dir, 'unstaged')).files, 'a.txt')
  await stageHunk(dir, 'a.txt', file.hunks[0].id)
  assert.equal(await stagedContent(dir, 'a.txt'), lines(12))

  await stageFile(dir, 'b.txt')
  await unstageFile(dir, 'b.txt')
  assert.equal(isStaged(dir, 'b.txt'), false)

  const stagedA = fileOf((await getReviewDiff(dir, 'staged')).files, 'a.txt')
  await unstageHunk(dir, 'a.txt', stagedA.hunks[0].id)
  assert.equal(isStaged(dir, 'a.txt'), false, '没有 HEAD 也能取消暂存')

  await stageFile(dir, 'a.txt')
  await revertFile(dir, 'b.txt')
  const result = await commit(dir, 'first commit')
  assert.equal(result.subject, 'first commit')
  assert.equal(gitOut(dir, ['log', '--format=%s']).trim(), 'first commit')
})

test('提交：只提交已暂存的部分', async (t) => {
  const dir = setup(t)
  write(dir, 'a.txt', lines(40))
  commitAll(dir, 'init')
  change(dir, 'a.txt', { 4: 'CHANGED-5', 34: 'CHANGED-35' })
  await assert.rejects(commit(dir, 'x'), /没有已暂存的改动/)
  await assert.rejects(commit(dir, '   '), /请先写提交信息/)

  const file = fileOf((await getReviewDiff(dir, 'unstaged')).files, 'a.txt')
  await stageHunk(dir, 'a.txt', file.hunks[0].id)
  const done = await commit(dir, '只提交第一处改动\n\n说明正文')
  assert.match(done.hash, /^[0-9a-f]{7,}$/)
  assert.equal(gitOut(dir, ['log', '-1', '--format=%B']).trim(), '只提交第一处改动\n\n说明正文')
  assert.match(gitOut(dir, ['show', 'HEAD:a.txt']), /CHANGED-5/)
  assert.doesNotMatch(gitOut(dir, ['show', 'HEAD:a.txt']), /CHANGED-35/)
  // porcelain 输出 " M"：第二列的 M 表示未暂存，前导空格有意义，只去掉结尾换行
  assert.equal(gitOut(dir, ['status', '--porcelain']).trimEnd(), ' M a.txt', '第二个块仍是未暂存改动')
})

test('autocrlf=true 的仓库：CRLF 文件按块暂存和还原后换行符保持 CRLF', async (t) => {
  const dir = initRepo(tempDir(), { autocrlf: true })
  t.after(() => cleanup(dir))
  const crlf = (text) => text.replace(/\n/g, '\r\n')
  write(dir, 'a.txt', crlf(lines(40)))
  commitAll(dir, 'init')
  change(dir, 'a.txt', { 4: 'CHANGED-5\r', 34: 'CHANGED-35\r' })
  assert.ok(read(dir, 'a.txt').includes('\r\n'), '前提：工作区是 CRLF')

  const file = fileOf((await getReviewDiff(dir, 'unstaged')).files, 'a.txt')
  assert.equal(file.hunks.length, 2)
  await stageHunk(dir, 'a.txt', file.hunks[1].id)
  assert.doesNotMatch(await stagedContent(dir, 'a.txt'), /\r/, 'autocrlf 下 blob 里存 LF')
  await revertHunk(dir, 'a.txt', file.hunks[0].id)

  const after = read(dir, 'a.txt')
  assert.equal(after, crlf(lines(40)).replace('line 35\r\n', 'CHANGED-35\r\n'), '整份文件仍是 CRLF，只少了一处改动')
})

test('autocrlf=true 的仓库：CRLF 新文件按块暂存后 blob 是 LF', async (t) => {
  const dir = initRepo(tempDir(), { autocrlf: true })
  t.after(() => cleanup(dir))
  write(dir, 'new.txt', lines(24).replace(/\n/g, '\r\n'))
  const file = fileOf((await getReviewDiff(dir, 'unstaged')).files, 'new.txt')
  await stageHunk(dir, 'new.txt', file.hunks[0].id)
  assert.equal(await stagedContent(dir, 'new.txt'), lines(12), 'index 里是 LF 的前 12 行')
  assert.ok(read(dir, 'new.txt').includes('\r\n'), '工作区文件没有被改写')

  const rest = gitOut(dir, ['diff'])
  assert.match(rest, /\+line 13/, '剩下的行显示为未暂存的新增')
  assert.doesNotMatch(rest, /^[-+]line (?:[1-9]|1[0-2])$/m, '已暂存的 12 行不再有差异')

  const remaining = fileOf((await getReviewDiff(dir, 'unstaged')).files, 'new.txt')
  await revertHunk(dir, 'new.txt', remaining.hunks[0].id)
  assert.equal(gitOut(dir, ['diff']).trim(), '', '工作区和 index 一致，换行符差异被 autocrlf 处理掉')
  assert.ok(read(dir, 'new.txt').includes('\r\n'), '工作区仍是 CRLF')
})

test('removeLines：保留每行原有的换行符', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tuforge-lines-'))
  try {
    const abs = join(dir, 'mixed.txt')
    writeFileSync(abs, 'a\r\nb\nc\r\n')
    await removeLines(abs, 2, 1)
    assert.equal(readFileSync(abs, 'utf8'), 'a\r\nc\r\n')
    await assert.rejects(removeLines(abs, 5, 1), /已经变了/)
  } finally {
    cleanup(dir)
  }
})
