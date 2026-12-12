// git worktree 隔离：每个任务一个独立的工作目录和分支，互不干扰，共享同一个 .git。
// 工作树默认建在应用数据目录下，不污染用户的项目目录。
import { exec } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, mkdir, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { WorktreeInfo } from '../shared/types'
import { currentBranch, git, hasHead, localBranches, repoRoot } from './git'

export interface CreateWorktreeOptions {
  /** 工作树名字，同时用作目录名和分支名后缀，如 t3f2a1-fix-login */
  name: string
  /** 起点分支；默认主检出当前所在的分支 */
  base?: string
  /** 新分支名；默认 tuforge/<name> */
  branch?: string
  /** 带入主检出的未提交改动（已跟踪的改动用 git apply，未跟踪文件直接复制） */
  carryChanges?: boolean
  /** 创建后在工作树里执行的初始化命令，如 npm install */
  setupCommand?: string
}

export interface CreateWorktreeResult {
  worktree: WorktreeInfo
  /** 带入改动时的非致命问题 */
  warnings: string[]
  /** 初始化命令输出的末尾部分 */
  setupOutput?: string
}

/** 单个未跟踪文件超过这个大小就不带入工作树 */
const MAX_CARRY_BYTES = 50 * 1024 * 1024
const SETUP_TIMEOUT = 600_000

const isWin = process.platform === 'win32'
const norm = (p: string): string => (isWin ? p.replace(/\\/g, '/').toLowerCase() : p)
/** 目录名：保留字母数字（含中文），Windows 文件名不允许的字符一律换成连字符 */
const safeName = (s: string): string => {
  const name = s.replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '')
  return !name || name === '.' || name === '..' ? 'repo' : name
}

/**
 * 把标题变成适合做分支名和目录名的短 slug：保留各种文字的字母和数字（中文、日文都行，git 分支名支持），
 * 其它字符换成连字符。全是符号时退回 task。
 */
export function slugify(text: string): string {
  const kept = text.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '')
  // 按字符而不是按 UTF-16 单元截断，免得把 emoji 之类切成半个
  return kept ? Array.from(kept).slice(0, 24).join('').replace(/-+$/g, '') : 'task'
}

export async function listWorktrees(repo: string): Promise<Array<{ path: string; branch: string | null }>> {
  const out = await git(repo, ['worktree', 'list', '--porcelain'])
  const list: Array<{ path: string; branch: string | null }> = []
  let current: { path: string; branch: string | null } | null = null
  for (const line of out.split('\n')) {
    if (line.startsWith('worktree ')) {
      current = { path: line.slice(9), branch: null }
      list.push(current)
    } else if (current && line.startsWith('branch ')) {
      const ref = line.slice(7).replace(/^refs\/heads\//, '')
      // 游离 HEAD 的 branch 行 detached: true
      current.branch = line.includes('detached') ? null : ref
    }
  }
  return list
}

/** 工作树里未提交的文件数；目录不在了返回 0 */
export async function dirtyCount(path: string): Promise<number> {
  try {
    const out = await git(path, ['status', '--porcelain'])
    return out.split('\n').filter(Boolean).length
  } catch {
    return 0
  }
}

/** 分支相对起点有多少个没合并回去的提交 */
export async function unmergedCount(repo: string, branch: string, base: string): Promise<number> {
  try {
    return Number((await git(repo, ['rev-list', '--count', `${base}..${branch}`])).trim()) || 0
  } catch {
    return 0
  }
}

async function runSetup(cwd: string, command: string): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    // exec 把整条命令交给系统 shell，命令里的引号原样保留
    exec(
      command,
      { cwd, timeout: SETUP_TIMEOUT, maxBuffer: 5 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        const tail = [stdout, stderr].filter(Boolean).join('\n').trim().split('\n').slice(-8).join('\n')
        if (err) reject(new Error(`工作树初始化命令失败：${tail || err.message}`))
        else resolvePromise(tail)
      }
    )
  })
}

/**
 * 创建（或复用）工作树。同名目录还在就直接复用；目录被手动删了但分支还在，就从分支重建。
 * worktreeRoot 是放工作树的根目录。
 */
export async function createWorktree(
  root: string,
  worktreeRoot: string,
  options: CreateWorktreeOptions
): Promise<CreateWorktreeResult> {
  const repo = await repoRoot(root)
  if (!repo) {
    throw new Error('当前工作区不是 Git 仓库，无法使用工作树隔离。可以改用"本地"模式，或先在终端执行 git init。')
  }
  const warnings: string[] = []
  const base = options.base || (await currentBranch(repo))
  const branch = options.branch || `tuforge/${options.name}`
  const path = join(worktreeRoot, safeName(basename(repo)), safeName(options.name))
  await mkdir(worktreeRoot, { recursive: true })

  let created = false
  const registered = (await listWorktrees(repo)).some((w) => norm(w.path) === norm(path))
  // git 里登记着不代表目录还在：被用户手动删掉时登记不会自动消失
  const present = registered && existsSync(path)
  if (!present) {
    // 清掉"目录已删但还登记着"的残留，否则 add 会拒绝
    await git(repo, ['worktree', 'prune']).catch(() => {})
    if ((await localBranches(repo)).includes(branch)) {
      await git(repo, ['worktree', 'add', path, branch])
      created = true
      if (registered) warnings.push(`工作树目录之前被删过，已从分支 ${branch} 重建（未提交的改动无法恢复）。`)
    } else {
      if (!(await hasHead(repo))) throw new Error('仓库还没有任何提交：先提交一次，再使用工作树隔离。')
      await git(repo, ['worktree', 'add', '-b', branch, path, base])
      created = true
    }
  }

  if (options.carryChanges) {
    const diff = await git(repo, ['diff', '--binary', 'HEAD']).catch(() => '')
    if (diff.trim()) {
      try {
        await git(path, ['apply', '--whitespace=nowarn'], { input: diff })
      } catch {
        warnings.push('主检出的未提交改动没能完整带入工作树，工作树从最后一次提交开始。')
      }
    }
    const untracked = (await git(repo, ['ls-files', '--others', '--exclude-standard', '-z'])).split('\0').filter(Boolean)
    for (const rel of untracked) {
      const src = join(repo, rel)
      const dest = join(path, rel)
      try {
        if ((await stat(src)).size > MAX_CARRY_BYTES) {
          warnings.push(`${rel} 超过 50MB，没有带入工作树。`)
          continue
        }
        await mkdir(dirname(dest), { recursive: true })
        await cp(src, dest, { recursive: true, force: false, errorOnExist: true })
      } catch { /* 目标已存在或无法复制，跳过 */ }
    }
  }

  let setupOutput: string | undefined
  // 初始化命令只在这次真的新建（或重建）了目录时才跑；复用已有工作树时不重复装依赖
  if (created && options.setupCommand?.trim()) setupOutput = await runSetup(path, options.setupCommand.trim())

  return { worktree: { path, branch, base, root: repo }, warnings, setupOutput }
}

/** 删除工作树。deleteBranch 时连分支一起删（没合并的提交也会丢，调用方必须先确认） */
export async function removeWorktree(repo: string, path: string, branch: string | null, deleteBranch: boolean): Promise<void> {
  await git(repo, ['worktree', 'remove', '--force', path]).catch(() => git(repo, ['worktree', 'prune']))
  if (deleteBranch && branch) await git(repo, ['branch', '-D', branch]).catch(() => {})
}
