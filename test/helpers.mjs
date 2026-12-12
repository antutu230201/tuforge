// 测试辅助：临时目录、临时 git 仓库。所有测试都用真实 git 验证，不 mock。
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'

export function tempDir(prefix = 'tuforge-test-') {
  return mkdtempSync(join(tmpdir(), prefix))
}

export function gitOut(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

/** 建一个干净的临时仓库：固定身份、不签名、明确关掉 autocrlf（结果可预期） */
export function initRepo(dir, { autocrlf = false } = {}) {
  gitOut(dir, ['init', '-q', '-b', 'main'])
  gitOut(dir, ['config', 'user.email', 'test@tuforge.local'])
  gitOut(dir, ['config', 'user.name', 'tuforge-test'])
  gitOut(dir, ['config', 'commit.gpgsign', 'false'])
  gitOut(dir, ['config', 'core.autocrlf', String(autocrlf)])
  // 有些沙箱环境的 git 包装器会把 core.autocrlf 从仓库 config 里剥掉，
  // 配置写了也不生效（本地复现时两个 autocrlf 测试就是这么挂的，真实 git/CI 上不剥）。
  // 再用环境变量配置兜一层：GIT_CONFIG_* 与仓库 config 等价、优先级更高，
  // 测试进程后续起的所有 git 子进程（包括产品代码起的）都会继承。
  // 同一测试文件里的用例顺序执行，每次建仓库都按本次的 autocrlf 重设，不会串。
  if (autocrlf) {
    process.env.GIT_CONFIG_COUNT = '1'
    process.env.GIT_CONFIG_KEY_0 = 'core.autocrlf'
    process.env.GIT_CONFIG_VALUE_0 = 'true'
  } else {
    delete process.env.GIT_CONFIG_COUNT
    delete process.env.GIT_CONFIG_KEY_0
    delete process.env.GIT_CONFIG_VALUE_0
  }
  return dir
}

export function write(dir, rel, content) {
  const abs = join(dir, rel)
  mkdirSync(dirname(abs), { recursive: true })
  writeFileSync(abs, content)
  return abs
}

export const read = (dir, rel) => readFileSync(join(dir, rel), 'utf8')

export function commitAll(dir, message) {
  gitOut(dir, ['add', '-A'])
  gitOut(dir, ['commit', '-q', '-m', message])
}

/** 文件是否在 index 里 */
export function isStaged(dir, rel) {
  try {
    gitOut(dir, ['ls-files', '--error-unmatch', '--', rel])
    return true
  } catch {
    return false
  }
}

export const stagedContent = (dir, rel) => gitOut(dir, ['show', `:${rel}`])

/** 删临时目录。Windows 上进程刚退出时目录可能还被占着，重试几秒 */
export async function cleanup(dir) {
  for (let attempt = 0; ; attempt++) {
    try {
      rmSync(dir, { recursive: true, force: true })
      return
    } catch (err) {
      if (attempt >= 25) throw err
      await new Promise((r) => setTimeout(r, 200))
    }
  }
}
