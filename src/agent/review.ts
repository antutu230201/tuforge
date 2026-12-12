// Review 面板的 git 操作：取 diff、按块/按文件 暂存、取消暂存、还原，以及提交、推送、合并。
// 约定：
// - "接受"= 暂存（进 index），"放弃"= 还原（工作区撤回改动）
// - 每次操作都重新取一遍 diff 并核对块的内容哈希，对不上就拒绝，避免作用到已经变了的改动上
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { ReviewFile, ReviewScope } from '../shared/types'
import { binaryFile, countHunk, hunkPatch, newFilePatch, parseUnifiedDiff, type FilePatch, type RawHunk } from './diff'
import { currentBranch, git, hasHead } from './git'

const DIFF_ARGS = ['--no-color', '--no-ext-diff', '--no-renames', '--unified=3']
/** 一个文件的 diff 超过这么多行，界面默认折叠 */
const MAX_DIFF_LINES = 1500
const MAX_PREVIEW_BYTES = 2_000_000

/** 未跟踪且没被忽略的文件 */
export async function untrackedFiles(repo: string): Promise<string[]> {
  const out = await git(repo, ['ls-files', '--others', '--exclude-standard', '-z'])
  return out.split('\0').filter(Boolean)
}

/** 文件是否已在 index 里（已跟踪，或至少暂存过一部分） */
export async function inIndex(repo: string, path: string): Promise<boolean> {
  try {
    await git(repo, ['ls-files', '--error-unmatch', '--', path])
    return true
  } catch {
    return false
  }
}

/** 仓库是否开了 autocrlf：开了的话 git 存的 blob 是 LF */
async function storesLf(repo: string): Promise<boolean> {
  try {
    const value = (await git(repo, ['config', '--get', 'core.autocrlf'])).trim()
    return value === 'true' || value === 'input'
  } catch {
    return false
  }
}

async function untrackedPatch(repo: string, path: string): Promise<FilePatch> {
  const buf = await readFile(join(repo, path))
  if (buf.subarray(0, 8000).includes(0)) return { ...binaryFile(path, 'A'), untracked: true }
  if (buf.length > MAX_PREVIEW_BYTES) return { ...binaryFile(path, 'A'), binary: false, untracked: true, tooLarge: true }
  return { ...newFilePatch(path, buf.toString('utf8'), { crlfToLf: await storesLf(repo) }), untracked: true }
}

async function patchOf(repo: string, scope: 'unstaged' | 'staged', path: string): Promise<FilePatch | null> {
  if (!(await inIndex(repo, path))) return scope === 'unstaged' ? untrackedPatch(repo, path) : null
  const text = await git(repo, ['diff', ...DIFF_ARGS, ...(scope === 'staged' ? ['--cached'] : []), '--', path])
  return parseUnifiedDiff(text)[0] ?? null
}

function toReviewFile(patch: FilePatch): ReviewFile {
  let additions = 0
  let deletions = 0
  let total = 0
  for (const hunk of patch.hunks) {
    const count = countHunk(hunk)
    additions += count.additions
    deletions += count.deletions
    total += hunk.lines.length
  }
  return {
    path: patch.path,
    status: patch.status,
    binary: patch.binary,
    additions,
    deletions,
    untracked: Boolean(patch.untracked),
    tooLarge: Boolean(patch.tooLarge) || total > MAX_DIFF_LINES,
    hunks: patch.hunks.map((hunk) => ({
      ...hunk,
      lines: hunk.lines.map(({ type, oldNo, newNo, text }) => ({ type, oldNo, newNo, text }))
    }))
  }
}

/** 取某个范围的 diff。branch 范围需要 baseBranch（分支或 @{u}），表示"这条分支相对基点的已提交改动" */
export async function getReviewDiff(
  repo: string,
  scope: ReviewScope,
  baseBranch?: string | null
): Promise<{ files: ReviewFile[]; base: string | null }> {
  if (scope === 'branch') {
    if (!baseBranch || !(await hasHead(repo))) return { files: [], base: null }
    let mergeBase: string
    try {
      mergeBase = (await git(repo, ['merge-base', 'HEAD', baseBranch])).trim()
    } catch {
      return { files: [], base: baseBranch }
    }
    const patches = parseUnifiedDiff(await git(repo, ['diff', ...DIFF_ARGS, mergeBase, 'HEAD']))
    return { files: patches.map(toReviewFile), base: baseBranch }
  }
  const text = await git(repo, ['diff', ...DIFF_ARGS, ...(scope === 'staged' ? ['--cached'] : [])])
  const files = parseUnifiedDiff(text).map(toReviewFile)
  if (scope === 'unstaged') {
    for (const path of await untrackedFiles(repo)) files.push(toReviewFile(await untrackedPatch(repo, path)))
  }
  files.sort((a, b) => a.path.localeCompare(b.path))
  return { files, base: null }
}

async function requireHunk(
  repo: string,
  scope: 'unstaged' | 'staged',
  path: string,
  hunkId: string
): Promise<{ patch: FilePatch; hunk: RawHunk }> {
  const patch = await patchOf(repo, scope, path)
  const hunk = patch?.hunks.find((h) => h.id === hunkId)
  if (!patch || !hunk) throw new Error('这块改动已经变了，请刷新后重试')
  return { patch, hunk }
}

async function apply(repo: string, patch: string, args: string[]): Promise<void> {
  await git(repo, ['apply', '--whitespace=nowarn', ...args], { input: patch })
}

/** 还原前备份到检查点目录，"回滚检查点"还能找回来 */
async function backup(repo: string, path: string, backupDir?: string): Promise<void> {
  if (!backupDir) return
  try {
    const dest = join(backupDir, new Date().toISOString().replace(/[:.]/g, '-'), path)
    await mkdir(dirname(dest), { recursive: true })
    await copyFile(join(repo, path), dest)
  } catch { /* 文件已不存在则无需备份 */ }
}

/**
 * 从文件里删掉一段行（行号从 1 起，按当前文件算）。保留每行原有的换行符。
 * 新文件的部分还原走这里：git apply -R 对"全新增"补丁的部分块不成立。
 */
export async function removeLines(abs: string, start: number, count: number): Promise<void> {
  const parts = (await readFile(abs, 'utf8')).split(/(?<=\n)/) // 每段自带换行符
  const lineCount = parts.length - (parts[parts.length - 1] === '' ? 1 : 0)
  if (start < 1 || count < 0 || start + count - 1 > lineCount) throw new Error('文件内容已经变了，请刷新后重试')
  parts.splice(start - 1, count)
  await writeFile(abs, parts.join(''), 'utf8')
}

export async function stageHunk(repo: string, path: string, hunkId: string): Promise<void> {
  const { patch, hunk } = await requireHunk(repo, 'unstaged', path, hunkId)
  if (patch.binary) return stageFile(repo, path)
  await apply(repo, hunkPatch(patch, hunk), ['--cached'])
}

export async function unstageHunk(repo: string, path: string, hunkId: string): Promise<void> {
  const { patch, hunk } = await requireHunk(repo, 'staged', path, hunkId)
  if (patch.binary) return unstageFile(repo, path)
  await apply(repo, hunkPatch(patch, hunk), ['--cached', '-R'])
}

/** 放弃未暂存的块：只动工作区，index 不变 */
export async function revertHunk(repo: string, path: string, hunkId: string, backupDir?: string): Promise<void> {
  const { patch, hunk } = await requireHunk(repo, 'unstaged', path, hunkId)
  if (patch.binary || patch.status === 'D') return revertFile(repo, path, backupDir)
  await backup(repo, path, backupDir)
  if (patch.untracked) return removeLines(join(repo, path), hunk.newStart, hunk.lines.length)
  await apply(repo, hunkPatch(patch, hunk), ['-R'])
}

/** 放弃已暂存的块：index 和工作区都撤回 */
export async function revertStagedHunk(repo: string, path: string, hunkId: string, backupDir?: string): Promise<void> {
  const { patch, hunk } = await requireHunk(repo, 'staged', path, hunkId)
  if (patch.binary || patch.status === 'D') return revertFile(repo, path, backupDir)
  await backup(repo, path, backupDir)
  await apply(repo, hunkPatch(patch, hunk), ['--cached', '-R'])
  try {
    if (patch.status === 'A') await removeLines(join(repo, path), hunk.newStart, hunk.lines.length)
    else await apply(repo, hunkPatch(patch, hunk), ['-R'])
  } catch (err) {
    throw new Error(`已取消暂存，但工作区没能还原：${err instanceof Error ? err.message : String(err)}`)
  }
}

export async function stageFile(repo: string, path: string): Promise<void> {
  await git(repo, ['add', '-A', '--', path])
}

export async function unstageFile(repo: string, path: string): Promise<void> {
  if (await hasHead(repo)) await git(repo, ['reset', '-q', 'HEAD', '--', path])
  else await git(repo, ['rm', '--cached', '-q', '--', path]).catch(() => { /* index 里本来就没有 */ })
}

/** 放弃整个文件的改动：已跟踪的恢复成 HEAD，新文件删除 */
export async function revertFile(repo: string, path: string, backupDir?: string): Promise<void> {
  await backup(repo, path, backupDir)
  if (await hasHead(repo)) {
    try {
      await git(repo, ['reset', '-q', 'HEAD', '--', path])
      await git(repo, ['checkout', 'HEAD', '--', path])
      return
    } catch { /* HEAD 里没有这个文件（新文件已暂存）：走下面删除 */ }
  }
  if (await inIndex(repo, path)) await git(repo, ['rm', '--cached', '-q', '--', path]).catch(() => {})
  await rm(join(repo, path), { force: true })
}

export async function stageAll(repo: string): Promise<void> {
  await git(repo, ['add', '-A'])
}

export async function unstageAll(repo: string): Promise<void> {
  if (await hasHead(repo)) await git(repo, ['reset', '-q'])
  else await git(repo, ['rm', '-r', '--cached', '-q', '.']).catch(() => {})
}

/** 放弃全部未提交改动（含删除未跟踪的新文件）。调用方必须先让用户确认。 */
export async function revertAll(repo: string, backupDir?: string): Promise<void> {
  const unstaged = await getReviewDiff(repo, 'unstaged')
  const staged = parseUnifiedDiff(await git(repo, ['diff', ...DIFF_ARGS, '--cached']))
  const paths = new Set([...unstaged.files.map((f) => f.path), ...staged.map((p) => p.path)])
  for (const path of paths) await revertFile(repo, path, backupDir)
}

async function hasStagedChanges(repo: string): Promise<boolean> {
  try {
    await git(repo, ['diff', '--cached', '--quiet'])
    return false
  } catch {
    return true
  }
}

export async function commit(repo: string, message: string): Promise<{ hash: string; subject: string }> {
  const text = message.trim()
  if (!text) throw new Error('请先写提交信息')
  if (!(await hasStagedChanges(repo))) throw new Error('没有已暂存的改动：先在"未暂存"里接受要提交的块')
  try {
    await git(repo, ['commit', '-q', '-F', '-'], { input: text })
  } catch (err) {
    // 这台电脑没配 Git 的用户名和邮箱：git 的原话是一大段英文，换成能照着做的提示
    if (/Author identity unknown|Please tell me who you are/i.test(String((err as Error)?.message ?? err))) {
      throw new Error('这台电脑还没有配置 Git 的用户名和邮箱，提交不了。在终端里执行下面两行（换成你自己的）：\ngit config --global user.name "你的名字"\ngit config --global user.email "你的邮箱"')
    }
    throw err
  }
  const [hash = '', subject = ''] = (await git(repo, ['log', '-1', '--format=%h%x1f%s'])).trim().split('\x1f')
  return { hash, subject }
}

/** 推送当前分支到 origin（第一次推送会建立上游） */
export async function push(repo: string): Promise<string> {
  try {
    await git(repo, ['remote', 'get-url', 'origin'])
  } catch {
    throw new Error('没有名为 origin 的远程仓库。先在终端执行 git remote add origin <地址>')
  }
  await git(repo, ['push', '-u', 'origin', 'HEAD'], { timeout: 120_000 })
  return currentBranch(repo)
}

/** 把 branch 合并进 repo 当前检出的分支；有冲突就撤回合并，不动任何文件 */
export async function mergeBranch(repo: string, branch: string): Promise<string> {
  try {
    await git(repo, ['merge', '--no-edit', branch], { timeout: 120_000 })
    return currentBranch(repo)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (/CONFLICT|Automatic merge failed/.test(message)) {
      await git(repo, ['merge', '--abort']).catch(() => {})
      throw new Error(`合并有冲突，已撤回，没有改动任何文件。\n\n${message}`)
    }
    throw new Error(`合并失败：${message}`)
  }
}
