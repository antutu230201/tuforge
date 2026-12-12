// 用真正的 MCP 客户端，通过 stdio 连上编译出来的 dist/cli.js，逐个调用工具。
// 验证的是"别人 npx 装上之后拿到的那个东西"，而不是源码里的函数。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const here = dirname(fileURLToPath(import.meta.url))
const cli = resolve(here, '..', 'dist', 'cli.js')

async function connect(file) {
  const client = new Client({ name: 'test-client', version: '1.0.0' })
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli], env: { ...process.env, TUFORGE_COST_FILE: file }, stderr: 'pipe' }))
  return client
}

/** 取工具返回的文本；isError 的话抛出来方便断言 */
async function call(client, name, args = {}) {
  const result = await client.callTool({ name, arguments: args })
  const text = result.content.map((c) => c.text ?? '').join('\n')
  return { text, isError: Boolean(result.isError) }
}

test.before(() => {
  assert.ok(existsSync(cli), `先构建：找不到 ${cli}（在 packages/cost-mcp 里跑 npm run build）`)
})

test('工具齐全，描述和入参都带上了', async (t) => {
  const client = await connect(join(mkdtempSync(join(tmpdir(), 'cost-mcp-')), 'costs.json'))
  t.after(() => client.close())
  const { tools } = await client.listTools()
  const names = tools.map((x) => x.name).sort()
  assert.deepEqual(names, [
    'budget_status', 'cost_summary', 'discount_window', 'list_prices', 'list_records',
    'record_usage', 'remove_price', 'set_budget', 'upsert_price'
  ])
  for (const tool of tools) assert.ok(tool.description?.length > 10, `${tool.name} 要有像样的描述，模型才知道什么时候用`)
  const record = tools.find((x) => x.name === 'record_usage')
  assert.ok(record.inputSchema.required.includes('model'), 'record_usage 必填 model')
})

test('记账 → 汇总 → 预算：全流程，数据真的写进了账本文件', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cost-mcp-'))
  const file = join(dir, 'costs.json')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const client = await connect(file)
  t.after(() => client.close())

  const empty = await call(client, 'cost_summary')
  assert.equal(empty.text, '这段时间没有记录。')

  // 用没有折扣时段的服务商：结果不随测试运行的钟点变化（折扣时段的算法在 core.test 里用固定时钟验证）
  const recorded = await call(client, 'record_usage', { agent: 'tuforge', model: 'deepseek-chat', provider: 'no-discount', prompt_tokens: 1000000, completion_tokens: 500000 })
  assert.equal(recorded.isError, false)
  assert.match(recorded.text, /^已记账 ¥4\.20（deepseek-chat，输入 1,000,000 \/ 输出 500,000 tokens）/, '兜底价 2.8 + 1.4，没有打折')
  assert.ok(existsSync(file), '账本文件已创建')
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(saved.records.length, 1)
  assert.equal(saved.records[0].agent, 'tuforge')
  assert.equal(saved.records[0].cost, 4.2)

  await call(client, 'set_budget', { period: 'daily', amount: 1 })
  const budget = await call(client, 'budget_status')
  assert.match(budget.text, /每天预算 ¥1\.00：已用 ¥4\.20（420%），还剩 ¥-3\.20.*（已超支！）/)
  assert.match(budget.text, /00:00 重置/)

  const summary = await call(client, 'cost_summary', { days: 1, group_by: 'model' })
  assert.match(summary.text, /1 次调用：¥4\.20/)
  assert.match(summary.text, /按模型：\n- deepseek-chat：¥4\.20（1 次/)
  assert.match(summary.text, /每天预算 ¥1\.00：已用 ¥4\.20/, '汇总和记账都会顺带报预算')

  const records = await call(client, 'list_records')
  assert.match(records.text, /tuforge  deepseek-chat  1,500,000 tokens  ¥4\.20/)
})

test('价格表：设置、通配、列出、删除；折扣窗口给出等待时间和省多少', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cost-mcp-'))
  const file = join(dir, 'costs.json')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const client = await connect(file)
  t.after(() => client.close())

  const set = await call(client, 'upsert_price', {
    provider: 'my-plan', model: '*', input: 4, output: 16, currency: 'CNY',
    discount_start: '00:30', discount_end: '07:30', discount_rate: 0.5, note: '我的套餐'
  })
  assert.match(set.text, /已设置 my-plan \/ \*：输入 ¥4\.00，输出 ¥16\.00，00:30–07:30 5 折/)

  const listed = await call(client, 'list_prices')
  assert.match(listed.text, /my-plan \/ \*：输入 ¥4\.00，输出 ¥16\.00，00:30–07:30 5 折 — 我的套餐/)
  assert.match(listed.text, /\* \/ \*：输入 ¥2\.80，输出 ¥2\.80/, '默认兜底价还在')

  const window = await call(client, 'discount_window', { provider: 'my-plan', model: 'anything', prompt_tokens: 1000000, completion_tokens: 250000 })
  // 现在在不在时段里取决于跑测试的钟点，两种说法都要对得上
  assert.match(window.text, /my-plan\/anything 现在(就在折扣时段（5 折），还有 \d+ 分钟结束。|不在折扣时段。\d+ 分钟后开始（5 折）。)/)
  assert.match(window.text, /按 1,000,000 输入 \+ 250,000 输出 tokens 估算：现在 ¥(8\.00，等到折扣时段 ¥4\.00，可省 ¥4\.00|4\.00)。/)

  const none = await call(client, 'discount_window', { provider: 'unknown-provider', model: 'm' })
  assert.equal(none.text, 'unknown-provider/m 没有配置折扣时段。')

  const removed = await call(client, 'remove_price', { provider: 'my-plan', model: '*' })
  assert.match(removed.text, /已删除/)
  assert.match((await call(client, 'remove_price', { provider: 'my-plan', model: '*' })).text, /没有找到/)
})

test('入参不合法：给得出原因，账本不被写坏', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cost-mcp-'))
  const file = join(dir, 'costs.json')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const client = await connect(file)
  t.after(() => client.close())

  // 协议层（入参 schema）拦下来的：SDK 把 JSON-RPC 错误包成 isError 结果返回
  for (const [name, args] of [
    ['upsert_price', { provider: 'x', model: 'y', input: -1, output: 2 }],
    ['set_budget', { period: 'weekly', amount: 5 }],
    ['record_usage', { agent: 'a', model: 'm' }]
  ]) {
    const rejected = await call(client, name, args)
    assert.equal(rejected.isError, true, `${name} 的非法入参应该报错`)
    assert.match(rejected.text, /Invalid arguments/, `${name}: ${rejected.text}`)
  }

  // 业务规则拦下来的：isError 结果 + 人话原因
  const emptyProvider = await call(client, 'upsert_price', { provider: '', model: 'y', input: 1, output: 2 })
  assert.equal(emptyProvider.isError, true)
  assert.match(emptyProvider.text, /价格必须指定 provider/)
  const partial = await call(client, 'upsert_price', { provider: 'x', model: 'y', input: 1, output: 2, discount_start: '22:00' })
  assert.equal(partial.isError, true)
  assert.match(partial.text, /折扣时段需要同时给出/)
  const badClock = await call(client, 'upsert_price', { provider: 'x', model: 'y', input: 1, output: 2, discount_start: '晚上', discount_end: '08:00', discount_rate: 0.5 })
  assert.equal(badClock.isError, true)
  assert.match(badClock.text, /HH:MM/)

  await call(client, 'record_usage', { agent: 'a', model: 'm', prompt_tokens: 100, completion_tokens: 100 })
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(saved.records.length, 1)
  assert.ok(!saved.prices.some((p) => p.provider === 'x'), '失败的操作没有写进价格表')
})

test('换一个进程再连同一个账本：数据还在', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cost-mcp-'))
  const file = join(dir, 'costs.json')
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const first = await connect(file)
  await call(first, 'record_usage', { agent: 'claude-code', model: 'm', provider: 'deepseek', prompt_tokens: 1000000, completion_tokens: 0 })
  await call(first, 'set_budget', { period: 'monthly', amount: 50 })
  await first.close()

  const second = await connect(file)
  t.after(() => second.close())
  assert.match((await call(second, 'cost_summary', { group_by: 'agent' })).text, /- claude-code：¥2\.80/)
  assert.match((await call(second, 'budget_status')).text, /每月预算 ¥50\.00：已用 ¥2\.80（6%）/)
})

test('账本文件损坏：不丢数据，坏文件另存后新建', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cost-mcp-'))
  const file = join(dir, 'costs.json')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(file, '{ 这不是合法的 JSON')

  const client = await connect(file)
  t.after(() => client.close())
  assert.match((await call(client, 'cost_summary')).text, /这段时间没有记录/)
  const leftovers = (await import('node:fs')).readdirSync(dir)
  assert.equal(leftovers.length, 2, '坏文件被改名留下，另有一份新的账本')
  assert.ok(leftovers.some((name) => name.startsWith('costs.json.broken-')))
})
