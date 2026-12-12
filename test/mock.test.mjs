// 离线演示模型端到端：走真实的 runAgent + 真实工具，最后用 node 真的验证修复结果
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { tempDir, write, read, cleanup } from './helpers.mjs'
import { runAgent } from '../src/agent/loop.ts'
import { createTools } from '../src/agent/tools/index.ts'
import { BackgroundTasks } from '../src/agent/background.ts'
import { pickFile } from '../src/agent/providers/mock.ts'

const require = createRequire(import.meta.url)
const BUGGY = 'function add(a, b) {\n  return a - b\n}\nmodule.exports = { add }\n'

async function runMock(dir, prompt, tools, provider) {
  const events = []
  const messages = await runAgent(
    { provider, tools, maxSteps: 15, approve: async () => true },
    [{ role: 'system', content: 'sys' }, { role: 'user', content: prompt }],
    (e) => events.push(e)
  )
  return { events, messages }
}

test('修 bug：真读文件、真改文件、真跑验证命令', async (t) => {
  const dir = tempDir()
  t.after(() => cleanup(dir))
  write(dir, 'math.js', BUGGY)
  const { MockProvider } = await import('../src/agent/providers/mock.ts')
  const provider = new MockProvider({ delayMs: 0 })
  const { events } = await runMock(dir, 'math.js 里的 add 函数有 bug，修好它。', createTools(dir), provider)

  assert.equal(require(join(dir, 'math.js')).add(2, 3), 5, 'bug 真的被修好了')
  const names = events.filter((e) => e.type === 'tool-start').map((e) => e.call.name)
  assert.deepEqual(names, ['list_files', 'read_file', 'update_plan', 'edit_file', 'run_command', 'update_plan'])
  assert.equal(events.at(-1).type, 'done')
  const last = events.filter((e) => e.type === 'assistant').at(-1).message
  assert.match(last.content, /add\(2,3\) = 5/)
  assert.ok(provider.totalUsage.totalTokens > 0)
  assert.ok(events.some((e) => e.type === 'tool-end' && e.name === 'run_command' && /add\(2,3\) = 5/.test(e.content)), '验证命令的真实输出回到界面事件里')
})

test('流式输出：正文按小片到达，思考过程单独成流，两者不混在一起', async (t) => {
  const dir = tempDir()
  t.after(() => cleanup(dir))
  write(dir, 'math.js', BUGGY)
  const { MockProvider } = await import('../src/agent/providers/mock.ts')
  const provider = new MockProvider({ delayMs: 0, reasoning: true })
  const tokens = []
  const reasoning = []
  await runAgent(
    { provider, tools: createTools(dir), maxSteps: 15, approve: async () => true },
    [{ role: 'system', content: 'sys' }, { role: 'user', content: 'math.js 里的 add 有 bug，修好它' }],
    (e) => {
      if (e.type === 'token') tokens.push(e.text)
      else if (e.type === 'reasoning') reasoning.push(e.text)
    }
  )
  assert.ok(tokens.length > 20, `正文是分很多片到达的（实际 ${tokens.length} 片）`)
  assert.ok(tokens.every((chunk) => chunk.length <= 3), '每片最多 3 个字符')
  assert.match(tokens.join(''), /我先看一下项目结构/)
  assert.match(reasoning.join(''), /先列文件了解项目/)
  assert.doesNotMatch(tokens.join(''), /先列文件了解项目/, '思考过程不会混进正文')
})

test('闲聊：不调工具，直接回答', async (t) => {
  const dir = tempDir()
  t.after(() => cleanup(dir))
  const { MockProvider } = await import('../src/agent/providers/mock.ts')
  const { events } = await runMock(dir, '你好', createTools(dir), new MockProvider({ delayMs: 0 }))
  assert.equal(events.filter((e) => e.type === 'tool-start').length, 0)
  assert.equal(events.at(-1).type, 'done')
  assert.match(events.find((e) => e.type === 'assistant').message.content, /离线演示模式/)
})

test('上下文压缩时的摘要请求（不带工具）：返回备忘而不是去调工具', async (t) => {
  const dir = tempDir()
  t.after(() => cleanup(dir))
  const { MockProvider } = await import('../src/agent/providers/mock.ts')
  const reply = await new MockProvider({ delayMs: 0 }).chat(
    [{ role: 'system', content: '压缩' }, { role: 'user', content: 'user: 修 bug\nassistant: 好的' }],
    []
  )
  assert.equal(reply.toolCalls, undefined)
  assert.match(reply.content, /工作备忘[\s\S]*修 bug/)
})

test('审批被拒：不会改文件，最后给出说明', async (t) => {
  const dir = tempDir()
  t.after(() => cleanup(dir))
  write(dir, 'math.js', BUGGY)
  const { MockProvider } = await import('../src/agent/providers/mock.ts')
  const events = []
  await runAgent(
    { provider: new MockProvider({ delayMs: 0 }), tools: createTools(dir), maxSteps: 15, approve: async () => false },
    [{ role: 'system', content: 'sys' }, { role: 'user', content: '修好 math.js 的 add' }],
    (e) => events.push(e)
  )
  assert.equal(read(dir, 'math.js'), BUGGY, '文件没动')
  assert.ok(events.some((e) => e.type === 'approval-request' && e.call.name === 'edit_file'))
  assert.equal(events.at(-1).type, 'done')
})

test('启动开发服务器并预览：后台任务 + read_output + open_preview', async (t) => {
  const dir = tempDir()
  t.after(() => cleanup(dir))
  write(dir, 'index.html', '<h1>hi</h1>\n')
  const port = String(20000 + Math.floor(Math.random() * 20000))
  process.env.TUFORGE_MOCK_PORT = port
  t.after(() => { delete process.env.TUFORGE_MOCK_PORT })
  const { MockProvider } = await import('../src/agent/providers/mock.ts')
  const background = new BackgroundTasks()
  const opened = []
  const events = []
  try {
    await runAgent(
      { provider: new MockProvider({ delayMs: 0 }), tools: createTools(dir, { background, openPreview: (url) => opened.push(url) }), maxSteps: 15, approve: async () => true },
      [{ role: 'system', content: 'sys' }, { role: 'user', content: '启动开发服务器并预览页面' }],
      (e) => events.push(e)
    )
    assert.deepEqual(opened, [`http://localhost:${port}`], '预览工具被调用，地址是本机')
    const names = events.filter((e) => e.type === 'tool-start').map((e) => e.call.name)
    assert.deepEqual(names, ['list_files', 'read_file', 'update_plan', 'run_command', 'read_output', 'open_preview', 'update_plan'])
    assert.equal(background.list().length, 1, '开发服务器作为后台任务在跑')
    assert.equal(background.list()[0].running, true)
    // 服务器真的在监听
    const res = await fetch(`http://localhost:${port}/`)
    assert.equal(res.status, 200)
    assert.match(await res.text(), /本地开发服务器已启动/)
  } finally {
    await background.stopAll()
  }
})

test('pickFile：优先用户点名的文件，否则取第一个源码文件', () => {
  const listing = 'README.md\nsrc/a.ts\npackage.json\nsrc/b.js'
  assert.equal(pickFile('修一下 src/b.js 的问题', listing), 'src/b.js')
  assert.equal(pickFile('b.js 有 bug', listing), 'src/b.js')
  assert.equal(pickFile('看看项目', listing), 'README.md')
  assert.equal(pickFile('看看项目', ''), null)
})
