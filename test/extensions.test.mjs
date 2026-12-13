// 插件清单 + write_file 模块风格自纠提示。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listExtensions } from '../src/agent/extensions.ts'
import { createTools, moduleStyleHint } from '../src/agent/tools/index.ts'

test('listExtensions：Skills 和 MCP 都列出来，坏配置标未启用', () => {
  const ws = mkdtempSync(join(tmpdir(), 'tuforge-ext-'))
  const home = mkdtempSync(join(tmpdir(), 'tuforge-home-'))
  mkdirSync(join(ws, '.tuforge', 'skills', '写测试'), { recursive: true })
  writeFileSync(join(ws, '.tuforge', 'skills', '写测试', 'SKILL.md'), '先写失败的测试')
  mkdirSync(join(ws, '.tuforge', 'skills', '空技能'), { recursive: true })
  mkdirSync(join(home, '.tuforge'), { recursive: true })
  writeFileSync(join(home, '.tuforge', 'mcp.json'), JSON.stringify({
    mcpServers: { 'cost-butler': { command: 'npx', args: ['-y', 'cost-butler-mcp'] }, broken: {} }
  }))
  writeFileSync(join(ws, '.tuforge', 'mcp.json'), '{ 不是 json')
  const items = listExtensions(ws, home)
  const byName = Object.fromEntries(items.map((i) => [i.name, i]))
  assert.equal(byName['写测试'].enabled, true)
  assert.equal(byName['写测试'].kind, 'skill')
  assert.equal(byName['空技能'].enabled, false)
  assert.equal(byName['cost-butler'].enabled, true)
  assert.match(byName['cost-butler'].detail, /npx -y cost-butler-mcp/)
  assert.equal(byName['broken'].enabled, false)
  assert.ok(items.some((i) => i.name.includes('解析失败') && !i.enabled))
})

test('moduleStyleHint：ESM/CJS 写反时提醒，写对不打扰', () => {
  assert.match(moduleStyleHint('greet.js', 'export function greet() {}', undefined), /module\.exports/)
  assert.equal(moduleStyleHint('greet.js', 'module.exports = { greet }', undefined), '')
  assert.equal(moduleStyleHint('greet.js', 'export function greet() {}', 'module'), '')
  assert.match(moduleStyleHint('greet.js', 'module.exports = {}', 'module'), /export/)
  assert.match(moduleStyleHint('a.mjs', 'module.exports = {}', undefined), /ESM/)
  assert.match(moduleStyleHint('a.cjs', 'export const x = 1', undefined), /CommonJS/)
  assert.equal(moduleStyleHint('a.ts', 'export const x = 1', undefined), '')
})

test('write_file 真写 ESM 到无 package.json 的目录时，工具结果带自纠提醒', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'tuforge-write-'))
  const write = createTools(ws).find((t) => t.name === 'write_file')
  const bad = await write.execute({ path: 'greet.js', content: 'export function greet(name) { return "你好，" + name }' })
  assert.match(bad, /提醒/)
  const good = await write.execute({ path: 'greet.js', content: 'function greet(name) { return "你好，" + name }\nmodule.exports = { greet }' })
  assert.doesNotMatch(good, /提醒/)
})
