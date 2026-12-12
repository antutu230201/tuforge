// 主循环：审批、拒绝、未知工具、步数用尽、停止、出错。用剧本 provider 驱动真实的 runAgent。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runAgent, AgentAbortedError } from '../src/agent/loop.ts'

const echo = {
  name: 'echo',
  description: '回显',
  parameters: { type: 'object', properties: { text: { type: 'string' } } },
  requiresApproval: false,
  execute: async (args) => `echo:${args.text}`
}

/** 按剧本依次返回的假模型；剧本里放 Error 表示这一轮请求抛错 */
function scripted(responses) {
  let index = 0
  return {
    id: 'scripted',
    async chat() {
      const next = responses[index++]
      if (next instanceof Error) throw next
      if (!next) throw new Error('剧本用完了')
      return next
    }
  }
}

const call = (name, args = {}, id = `call_${name}`) => ({
  role: 'assistant',
  content: '',
  toolCalls: [{ id, name, arguments: args }]
})
const final = (text) => ({ role: 'assistant', content: text })
const collect = () => {
  const events = []
  return { events, onEvent: (e) => events.push(e) }
}

test('正常完成：工具执行、事件顺序、历史内容', async () => {
  const ran = []
  const { events, onEvent } = collect()
  const messages = await runAgent(
    { provider: scripted([call('echo', { text: 'hi' }), final('好了')]), tools: [{ ...echo, execute: async (a) => { ran.push(a.text); return `echo:${a.text}` } }], maxSteps: 5, approve: async () => false },
    [{ role: 'system', content: 'sys' }, { role: 'user', content: '做点事' }],
    onEvent
  )
  assert.deepEqual(ran, ['hi'])
  assert.deepEqual(events.map((e) => e.type), ['assistant', 'tool-start', 'tool-end', 'assistant', 'done'])
  assert.equal(events[2].ok, true)
  assert.equal(events[2].content, 'echo:hi')
  assert.equal(messages.length, 5)
  assert.equal(messages[3].toolResult.content, 'echo:hi')
})

test('需要审批的工具：先发 approval-request，批准后才执行', async () => {
  const { events, onEvent } = collect()
  const asked = []
  await runAgent(
    { provider: scripted([call('guarded'), final('ok')]), tools: [{ ...echo, name: 'guarded', requiresApproval: true, execute: async () => 'ran' }], maxSteps: 5, approve: async (c) => { asked.push(c.name); return true } },
    [{ role: 'user', content: 'x' }],
    onEvent
  )
  assert.deepEqual(asked, ['guarded'])
  const types = events.map((e) => e.type)
  assert.ok(types.indexOf('approval-request') < types.indexOf('tool-start'), '审批事件在执行之前')
  assert.ok(events.some((e) => e.type === 'tool-end' && e.ok))
})

test('用户拒绝：工具不执行，模型收到拒绝说明', async () => {
  const { events, onEvent } = collect()
  let executed = false
  const messages = await runAgent(
    { provider: scripted([call('guarded'), final('知道了')]), tools: [{ ...echo, name: 'guarded', requiresApproval: true, execute: async () => { executed = true; return 'ran' } }], maxSteps: 5, approve: async () => false },
    [{ role: 'user', content: 'x' }],
    onEvent
  )
  assert.equal(executed, false)
  assert.equal(messages[2].content, '用户拒绝执行该工具')
  assert.equal(messages[2].toolResult.isError, true)
  assert.ok(events.some((e) => e.type === 'tool-end' && !e.ok && e.content === '用户拒绝执行该工具'))
})

test('未知工具：不执行，记一条错误结果', async () => {
  const { events, onEvent } = collect()
  const messages = await runAgent(
    { provider: scripted([call('nope'), final('ok')]), tools: [echo], maxSteps: 5, approve: async () => true },
    [{ role: 'user', content: 'x' }],
    onEvent
  )
  assert.equal(messages[2].content, '未知工具: nope')
  assert.ok(events.some((e) => e.type === 'tool-end' && !e.ok))
})

test('工具抛错：错误信息回喂给模型，循环继续', async () => {
  const { events, onEvent } = collect()
  const messages = await runAgent(
    { provider: scripted([call('boom'), final('修好了')]), tools: [{ ...echo, name: 'boom', execute: async () => { throw new Error('文件不存在') } }], maxSteps: 5, approve: async () => true },
    [{ role: 'user', content: 'x' }],
    onEvent
  )
  assert.equal(messages[2].content, '文件不存在')
  assert.equal(messages[2].toolResult.isError, true)
  assert.equal(messages.at(-1).content, '修好了')
})

test('步数用尽：发 max-steps 事件并返回当前历史', async () => {
  const { events, onEvent } = collect()
  const messages = await runAgent(
    { provider: scripted([call('echo'), call('echo'), call('echo'), call('echo')]), tools: [echo], maxSteps: 2, approve: async () => true },
    [{ role: 'user', content: 'x' }],
    onEvent
  )
  assert.equal(events.at(-1).type, 'max-steps')
  assert.ok(!events.some((e) => e.type === 'done'))
  assert.equal(messages.length, 5, '两步：2 条 assistant + 2 条 tool 结果 + 用户消息')
})

test('模型请求出错：错误原样抛出，onHistory 能拿到到目前为止的历史', async () => {
  const seen = []
  await assert.rejects(
    runAgent(
      { provider: scripted([call('echo'), new Error('模型 API 错误 500')]), tools: [echo], maxSteps: 5, approve: async () => true, onHistory: (m) => seen.push(m) },
      [{ role: 'user', content: 'x' }],
      () => {}
    ),
    /模型 API 错误 500/
  )
  const last = seen.at(-1)
  assert.equal(last.length, 3)
  assert.equal(last[2].toolResult.content, 'echo:undefined')
})

test('审批挂着时点停止：抛 AgentAbortedError，历史仍然合法', async () => {
  const controller = new AbortController()
  const seen = []
  const { events, onEvent } = collect()
  const approve = () => new Promise((resolve) => controller.signal.addEventListener('abort', () => resolve(false), { once: true }))
  await assert.rejects(
    runAgent(
      { provider: scripted([call('a'), call('b', {}, 'call_b')]), tools: [echo, { ...echo, name: 'b' }].map((t) => ({ ...t, requiresApproval: true, execute: async () => 'ran' })), maxSteps: 5, approve, signal: controller.signal, onHistory: (m) => seen.push(m) },
      [{ role: 'user', content: 'x' }],
      (e) => { onEvent(e); if (e.type === 'approval-request') setTimeout(() => controller.abort(), 10) }
    ),
    AgentAbortedError
  )
  const last = seen.at(-1)
  const ids = last.filter((m) => m.role === 'assistant').flatMap((m) => m.toolCalls.map((c) => c.id))
  const results = last.filter((m) => m.role === 'tool').map((m) => m.toolResult.toolCallId)
  assert.deepEqual(results.sort(), ids.sort(), '每个工具调用都有结果，没有悬空的')
  assert.ok(!events.some((e) => e.type === 'tool-start'))
})

test('工具执行中点停止：结果照样进历史，然后停止', async () => {
  const controller = new AbortController()
  const seen = []
  const slow = {
    name: 'slow',
    description: '',
    parameters: {},
    requiresApproval: false,
    execute: (args, signal) => new Promise((resolve) => signal.addEventListener('abort', () => resolve('被打断前的输出'), { once: true }))
  }
  await assert.rejects(
    runAgent(
      { provider: scripted([call('slow')]), tools: [slow], maxSteps: 5, approve: async () => true, signal: controller.signal, onHistory: (m) => seen.push(m) },
      [{ role: 'user', content: 'x' }],
      () => setTimeout(() => controller.abort(), 10)
    ),
    AgentAbortedError
  )
  const last = seen.at(-1)
  assert.equal(last.at(-1).toolResult.content, '被打断前的输出')
  assert.equal(last.at(-1).toolResult.isError, false)
})

test('模型请求中点停止：统一成 AgentAbortedError', async () => {
  const controller = new AbortController()
  const hanging = {
    id: 'hanging',
    chat: (messages, tools, onToken) => new Promise((_, reject) => controller.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))
  }
  setTimeout(() => controller.abort(), 10)
  await assert.rejects(runAgent({ provider: hanging, tools: [], maxSteps: 5, approve: async () => true, signal: controller.signal }, [{ role: 'user', content: 'x' }], () => {}), AgentAbortedError)
})
