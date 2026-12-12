// git 命令封装：统一的错误信息、超时、输出上限。引擎层不依赖 electron。
import { execFile } from 'node:child_process'

const DEFAULT_TIMEOUT = 30_000
const MAX_BUFFER = 50 * 1024 * 1024

export interface GitOptions {
  timeout?: number
  /** 写入 stdin。提交信息走这里，避免命令行转义问题 */
  input?: string
}

/** 在 cwd 执行 git；失败时 reject，错误信息取 stderr 的关键行 */
export function git(cwd: string, args: string[], options: GitOptions = {}): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    // core.quotepath=false：路径原样输出，非 ASCII 文件名不被转义成 \344 这类八进制
    const child = execFile(
      'git',
      ['-c', 'core.quotepath=false', ...args],
      { cwd, timeout: options.timeout ?? DEFAULT_TIMEOUT, maxBuffer: MAX_BUFFER, encoding: 'utf8', windowsHide: true },
      (err, stdout, stderr) => {
        if (err) reject(new Error(cleanError(stderr, err.message)))
        else resolvePromise(stdout)
      }
    )
    child.stdin?.on('error', () => { /* 进程提前退出时写 stdin 会报 EPIPE，忽略 */ })
    if (options.input !== undefined) child.stdin?.end(options.input)
  })
}

/** git 的报错常带一长串 hint，只留关键行 */
export function cleanError(stderr: string, fallback: string): string {
  const text = (stderr || fallback || '').trim()
  const lines = text.split('\n').filter((l) => !/^\s*hint:/.test(l)).map((l) => l.trim()).filter(Boolean)
  return lines.slice(0, 8).join('\n') || 'git 命令执行失败'
}

export async function repoRoot(dir: string): Promise<string | null> {
  try {
    return (await git(dir, ['rev-parse', '--show-toplevel'])).trim() || null
  } catch {
    return null
  }
}

/** 仓库是否已有提交（空仓库里很多命令需要 HEAD，得先问一下） */
export async function hasHead(cwd: string): Promise<boolean> {
  try {
    await git(cwd, ['rev-parse', '-q', '--verify', 'HEAD'])
    return true
  } catch {
    return false
  }
}

/** 当前分支名；游离 HEAD 时返回短哈希 */
export async function currentBranch(cwd: string): Promise<string> {
  // symbolic-ref 在还没有任何提交的仓库里也能给出分支名（rev-parse --abbrev-ref 会直接报错）
  try {
    return (await git(cwd, ['symbolic-ref', '--short', '-q', 'HEAD'])).trim()
  } catch {
    return (await git(cwd, ['rev-parse', '--short', 'HEAD'])).trim()
  }
}

export async function localBranches(cwd: string): Promise<string[]> {
  return (await git(cwd, ['branch', '--format=%(refname:short)'])).split('\n').map((s) => s.trim()).filter(Boolean)
}

export interface UpstreamInfo {
  upstream: string
  ahead: number
  behind: number
}

/** 上游分支与领先/落后提交数；没有上游时返回 null */
export async function upstreamInfo(cwd: string): Promise<UpstreamInfo | null> {
  try {
    const upstream = (await git(cwd, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'])).trim()
    const counts = (await git(cwd, ['rev-list', '--left-right', '--count', '@{u}...HEAD'])).trim().split(/\s+/)
    return { upstream, behind: Number(counts[0]), ahead: Number(counts[1]) }
  } catch {
    return null
  }
}

/** 最近若干条提交：短哈希 + 标题 */
export async function recentCommits(cwd: string, limit = 8): Promise<Array<{ hash: string; subject: string }>> {
  if (!(await hasHead(cwd))) return []
  const out = await git(cwd, ['log', `-${limit}`, '--format=%h%x1f%s%x1e'])
  return out
    .split('\x1e')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const [hash = '', subject = ''] = s.split('\x1f')
      return { hash, subject }
    })
}
