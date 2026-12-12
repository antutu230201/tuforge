// Review 里提交时的一个边界情况：这台电脑没配置 Git 的用户名和邮箱。
// git 的原话是一大段英文，界面应该给出能照着做的中文提示。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stageAll, commit } from '../src/agent/review.ts'

const IDENTITY = {
  GIT_AUTHOR_NAME: 'TuForge Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'TuForge Test',
  GIT_COMMITTER_EMAIL: 'test@example.com'
}
/** 让 git 完全找不到任何身份：全局配置指向一个不存在的文件，不看系统配置，环境变量里也没有 */
const NO_IDENTITY = { GIT_CONFIG_GLOBAL: '', GIT_CONFIG_NOSYSTEM: '1' }

test('没配置 Git 身份时提交：提示里直接给出该执行的两行命令', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'tuforge-noidentity-'))
  const env = { ...process.env, ...NO_IDENTITY, GIT_CONFIG_GLOBAL: join(repo, '没有这个文件') }
  for (const key of Object.keys(IDENTITY)) delete env[key]
  const git = (args, extra = {}) => execFileSync('git', args, { cwd: repo, env: { ...env, ...extra }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  writeFileSync(join(repo, 'a.txt'), '1\n')
  git(['init', '-q', '-b', 'main'])
  git(['add', '-A'])
  // 建仓库的这一次提交带上身份，只对这一次生效
  git(['commit', '-q', '-m', 'init'], IDENTITY)
  writeFileSync(join(repo, 'a.txt'), '2\n')

  const saved = {}
  const apply = (values) => {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
  const restore = { ...Object.fromEntries(Object.keys(IDENTITY).map((key) => [key, process.env[key]])), GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM }
  apply({ ...NO_IDENTITY, ...Object.fromEntries(Object.keys(IDENTITY).map((key) => [key, undefined])) })
  process.env.GIT_CONFIG_GLOBAL = join(repo, '没有这个文件')
  try {
    await stageAll(repo, 'unstaged')
    await assert.rejects(commit(repo, 'feat: 测试'), (err) => {
      assert.match(err.message, /git config --global user\.name/)
      assert.match(err.message, /git config --global user\.email/)
      return true
    })
  } finally {
    apply(restore)
  }
})
