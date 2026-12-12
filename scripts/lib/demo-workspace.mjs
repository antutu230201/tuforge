// 给界面验证和演示用的工作区：一个带典型 bug 的小项目（math.js 里把加法写成了减法）。
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const MATH_BUGGY = 'function add(a, b) {\n  return a - b\n}\nmodule.exports = { add }\n'

const git = (cwd, args) => execFileSync('git', ['-c', 'user.name=TuForge Demo', '-c', 'user.email=demo@example.com', ...args], { cwd, stdio: 'pipe' }).toString()

/** 建一个临时 Git 仓库：math.js（有 bug）、index.js、README.md。返回目录 */
export function makeDemoWorkspace() {
  const dir = mkdtempSync(join(tmpdir(), 'tuforge-demo-'))
  writeFileSync(join(dir, 'math.js'), MATH_BUGGY)
  writeFileSync(join(dir, 'index.js'), "const { add } = require('./math')\nconsole.log('1 + 2 =', add(1, 2))\n")
  writeFileSync(join(dir, 'README.md'), '# 演示项目\n\n`node index.js`\n')
  mkdirSync(join(dir, 'src'))
  writeFileSync(join(dir, 'src', 'greet.js'), 'module.exports = (name) => `你好，${name}`\n')
  git(dir, ['init', '-q', '-b', 'main'])
  git(dir, ['add', '-A'])
  git(dir, ['commit', '-q', '-m', 'init'])
  return dir
}
