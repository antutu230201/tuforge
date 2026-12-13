// 插件市场（本地版）：安装/卸载只写 ~/.tuforge，清单数据随应用打包、不联网。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { MARKETPLACE, installMarketplaceItem, marketplaceStatus, uninstallMarketplaceItem } from '../src/agent/marketplace.ts'
import { listExtensions } from '../src/agent/extensions.ts'
import { loadSkills } from '../src/agent/context/index.ts'
import { tempDir } from './helpers.mjs'

test('清单：成本管家 MCP + 三个 Skill 模板，内容都随包打包', () => {
  assert.deepEqual(MARKETPLACE.map((i) => i.id), ['cost-butler', 'code-review', 'write-tests', 'docs-writing'])
  for (const item of MARKETPLACE) {
    if (item.kind === 'mcp') assert.ok(item.mcp.command, item.id)
    else assert.ok(item.skill.trim().length > 50, item.id)
  }
})

test('装 Skill：写进 ~/.tuforge/skills，插件清单和系统提示都能看到；卸载只删它自己', async () => {
  const home = tempDir('tuforge-home-')
  const ws = tempDir('tuforge-ws-')
  assert.equal(marketplaceStatus(home).find((i) => i.id === 'code-review').installed, false)
  const after = installMarketplaceItem('code-review', home)
  assert.equal(after.find((i) => i.id === 'code-review').installed, true)
  const file = join(home, '.tuforge', 'skills', 'code-review', 'SKILL.md')
  assert.match(readFileSync(file, 'utf8'), /代码审查/)
  // extensions 扫描路径一致：全局技能也列出来
  const ext = listExtensions(ws, home).find((i) => i.name === 'code-review')
  assert.ok(ext && ext.enabled && ext.source === file)
  // 真正注入系统提示的加载也读得到
  assert.match(await loadSkills(ws, home), /技能：code-review/)
  const removed = uninstallMarketplaceItem('code-review', home)
  assert.equal(removed.find((i) => i.id === 'code-review').installed, false)
  assert.equal(existsSync(file), false)
  assert.equal(listExtensions(ws, home).some((i) => i.name === 'code-review'), false)
})

test('项目里同名 Skill 覆盖全局的（清单和注入都以项目为准）', async () => {
  const home = tempDir('tuforge-home-')
  const ws = tempDir('tuforge-ws-')
  installMarketplaceItem('write-tests', home)
  mkdirSync(join(ws, '.tuforge', 'skills', 'write-tests'), { recursive: true })
  writeFileSync(join(ws, '.tuforge', 'skills', 'write-tests', 'SKILL.md'), '项目自己的写测试规矩')
  const items = listExtensions(ws, home).filter((i) => i.name === 'write-tests')
  assert.equal(items.length, 1)
  assert.ok(items[0].source.startsWith(ws))
  const loaded = await loadSkills(ws, home)
  assert.match(loaded, /项目自己的写测试规矩/)
  assert.doesNotMatch(loaded, /复现 bug 的失败测试/)
})

test('装 MCP：合并进 ~/.tuforge/mcp.json 且不覆盖已有服务器；卸载只删自己那条', () => {
  const home = tempDir('tuforge-home-')
  mkdirSync(join(home, '.tuforge'), { recursive: true })
  writeFileSync(join(home, '.tuforge', 'mcp.json'), JSON.stringify({ mcpServers: { mine: { command: 'my-server' } } }))
  installMarketplaceItem('cost-butler', home)
  let config = JSON.parse(readFileSync(join(home, '.tuforge', 'mcp.json'), 'utf8'))
  assert.deepEqual(config.mcpServers['cost-butler'], { command: 'npx', args: ['-y', 'cost-butler-mcp'] })
  assert.deepEqual(config.mcpServers.mine, { command: 'my-server' }, '原有配置保留')
  assert.equal(marketplaceStatus(home).find((i) => i.id === 'cost-butler').installed, true)
  uninstallMarketplaceItem('cost-butler', home)
  config = JSON.parse(readFileSync(join(home, '.tuforge', 'mcp.json'), 'utf8'))
  assert.equal(config.mcpServers['cost-butler'], undefined)
  assert.deepEqual(config.mcpServers.mine, { command: 'my-server' })
})

test('mcp.json 坏了：安装报错且不覆盖原文件；未知 id 直接拒绝', () => {
  const home = tempDir('tuforge-home-')
  mkdirSync(join(home, '.tuforge'), { recursive: true })
  writeFileSync(join(home, '.tuforge', 'mcp.json'), '{ 坏了')
  assert.throws(() => installMarketplaceItem('cost-butler', home), /不是合法的 JSON/)
  assert.equal(readFileSync(join(home, '.tuforge', 'mcp.json'), 'utf8'), '{ 坏了', '原文件没被动过')
  assert.equal(marketplaceStatus(home).find((i) => i.id === 'cost-butler').installed, false)
  assert.throws(() => installMarketplaceItem('../../etc/passwd', home), /没有这个插件/)
  assert.throws(() => uninstallMarketplaceItem('nope', home), /没有这个插件/)
})

test('装 MCP 有内置配置时写内置的（含 env），不写清单里的 npx 兜底', () => {
  const home = tempDir('tuforge-home-')
  const builtin = { command: '/path/to/TuForge', args: ['/path/to/cost-butler.bundle.mjs'], env: { ELECTRON_RUN_AS_NODE: '1' } }
  installMarketplaceItem('cost-butler', home, builtin)
  const config = JSON.parse(readFileSync(join(home, '.tuforge', 'mcp.json'), 'utf8'))
  assert.deepEqual(config.mcpServers['cost-butler'], builtin)
})
