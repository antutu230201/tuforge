// 界面层的纯逻辑：聊天记录、线程路由、快捷键、命令、定时表单。
// 这些是不依赖 React 和 Electron 的普通函数，直接在 Node 里测。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyEvent, itemsFromMessages, toolDetail, toolLabel } from '../src/renderer/logic/chat-items.ts'
import {
  followUpsOf, initialThreadsState, lastTurnStart, needsHistory, nextAttention, orderedThreads, threadsReducer
} from '../src/renderer/logic/threads.ts'
import { formatKeys, matchShortcut } from '../src/renderer/logic/shortcuts.ts'
import { COMMANDS, parseCommand, suggestCommands } from '../src/renderer/logic/commands.ts'
import { emptyForm, formFromSchedule, fromLocalInput, scheduleFromForm, toLocalInput } from '../src/renderer/logic/schedule-form.ts'
import { formatElapsed, formatMoney, formatTime, formatTokens, shortenPath } from '../src/renderer/logic/format.ts'

const S1 = 'thread-1'
const S2 = 'thread-2'
const S8 = 'thread-8'
const S9 = 'thread-9'
const info = (id, extra = {}) => ({ id, title: `任务 ${id}`, isolation: 'local', createdAt: 1, updatedAt: 1, running: false, ...extra })
const boot = (threads, extra = {}) => threadsReducer(initialThreadsState, { type: 'boot', threads, pinned: [], ...extra })
const tool = (items, id) => items.find((x) => x.kind === 'tool' && x.id === id)
const text = (items) => items.filter((x) => x.kind === 'assistant').map((x) => x.text).join('|')
const run = (state, events) => events.reduce((s, event) => threadsReducer(s, { type: 'event', event }), state)

// ───────────── 聊天记录 ─────────────

test('历史消息 → 聊天记录：跳过系统提示，工具结果接回对应的工具行', () => {
  const items = itemsFromMessages([
    { role: 'system', content: '你是 TuForge' },
    { role: 'user', content: '修一下 math.js' },
    { role: 'assistant', content: '我先看看', toolCalls: [{ id: 'c1', name: 'read_file', arguments: { path: 'math.js' } }] },
    { role: 'tool', content: 'function add…', toolResult: { toolCallId: 'c1', content: 'function add…', isError: false } },
    { role: 'assistant', content: '', toolCalls: [{ id: 'c2', name: 'edit_file', arguments: { path: 'math.js' } }] },
    { role: 'tool', content: '用户拒绝执行该工具', toolResult: { toolCallId: 'c2', content: '用户拒绝执行该工具', isError: true } },
    { role: 'assistant', content: '', toolCalls: [{ id: 'c3', name: 'run_command', arguments: { command: 'npm test' } }] },
    { role: 'assistant', content: '修好了', reasoning: '想了一下' }
  ])
  assert.deepEqual(items.map((x) => x.kind), ['user', 'assistant', 'tool', 'tool', 'tool', 'assistant'])
  assert.equal(tool(items, 'c1').status, 'ok')
  assert.equal(tool(items, 'c1').output, 'function add…')
  assert.equal(tool(items, 'c1').args.path, 'math.js', '工具行的参数取自调用')
  assert.equal(tool(items, 'c2').status, 'denied', '被拒绝的调用')
  assert.equal(tool(items, 'c3').status, 'interrupted', '一直没有结果：那次任务被中断了')
  assert.equal(items.at(-1).reasoning, '想了一下')
})

test('历史消息：带图片的用户消息、压缩后的备忘、计划卡', () => {
  const items = itemsFromMessages([
    { role: 'user', content: [{ type: 'text', text: '看这个报错' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,xx' } }] },
    { role: 'user', content: '## 之前对话的压缩备忘\n- 改过 a.js\n- 还没跑测试' },
    { role: 'assistant', content: '', toolCalls: [
      { id: 'p1', name: 'update_plan', arguments: { steps: [{ title: '了解结构', status: 'done' }, { title: '修改', status: 'doing' }, '坏的步骤'] } }
    ] },
    { role: 'assistant', content: '继续', toolCalls: [
      { id: 'p2', name: 'update_plan', arguments: { steps: [{ title: '了解结构', status: 'done' }, { title: '修改', status: 'done' }] } }
    ] },
    { role: 'tool', content: '结果', toolResult: { toolCallId: 'zzz', content: '结果', isError: false } }
  ])
  assert.deepEqual(items.map((x) => x.kind), ['user', 'summary', 'plan', 'assistant', 'tool'])
  assert.equal(items[0].image, 'data:image/png;base64,xx', '图片保留')
  assert.equal(items[0].text, '看这个报错')
  assert.equal(items[1].text, '- 改过 a.js\n- 还没跑测试', '备忘去掉标题行')
  assert.deepEqual(items[2].steps, [
    { title: '了解结构', status: 'done' }, { title: '修改', status: 'done' }
  ], '计划卡只有一张，留在第一次出现的位置；后一次更新覆盖前一次；格式不对的步骤丢掉')
  assert.equal(tool(items, 'zzz').status, 'ok', '找不到对应调用的工具结果也画出来')
})

test('实时事件 → 聊天记录：流式输出、定稿、工具行状态流转', () => {
  let items = []
  items = applyEvent(items, { sessionId: S1, type: 'token', text: '我', channel: 'reasoning' })
  items = applyEvent(items, { sessionId: S1, type: 'token', text: '先看看', channel: 'reasoning' })
  items = applyEvent(items, { sessionId: S1, type: 'token', text: '我先', channel: 'content' })
  items = applyEvent(items, { sessionId: S1, type: 'token', text: '看看', channel: 'content' })
  assert.equal(items.length, 1, '思考和正文属于同一条正在输出的消息')
  assert.equal(items[0].reasoning, '我先看看')
  assert.equal(items[0].text, '我先看看')
  assert.equal(items[0].streaming, true)

  const same = applyEvent(items, { sessionId: S1, type: 'status', status: 'running' })
  assert.equal(same, items, '没变化时返回原数组，不白白触发重渲染')

  items = applyEvent(items, {
    sessionId: S1, type: 'assistant',
    message: { role: 'assistant', content: '我先看看。', toolCalls: [
      { id: 'c1', name: 'read_file', arguments: { path: 'a.js' } }, { id: 'c2', name: 'edit_file', arguments: { path: 'a.js' } }
    ] }
  })
  assert.equal(items[0].text, '我先看看。', '定稿以主进程给的完整内容为准')
  assert.equal(items[0].streaming, false)
  assert.equal(tool(items, 'c1').status, 'queued', '工具调用先登记上')
  assert.equal(tool(items, 'c2').status, 'queued')

  items = applyEvent(items, { sessionId: S1, type: 'tool-start', id: 'c1', name: 'read_file', args: { path: 'a.js' } })
  assert.equal(tool(items, 'c1').status, 'running')
  assert.equal(tool(items, 'c1').args.path, 'a.js', 'tool-start 不丢掉登记时的参数')
  items = applyEvent(items, { sessionId: S1, type: 'tool-end', id: 'c1', name: 'read_file', ok: true, content: '内容' })
  assert.equal(tool(items, 'c1').status, 'ok')
  assert.equal(tool(items, 'c1').output, '内容')

  items = applyEvent(items, { sessionId: S1, type: 'approval-request', id: 'c2', name: 'edit_file', args: { path: 'a.js' } })
  assert.equal(tool(items, 'c2').status, 'awaiting', '要审批的工具行标成待确认')
  items = applyEvent(items, { sessionId: S1, type: 'tool-end', id: 'c2', name: 'edit_file', ok: false, content: '用户拒绝执行该工具' })
  assert.equal(tool(items, 'c2').status, 'denied')
})

test('实时事件：纯工具调用的空消息不留气泡；计划调用不画成工具行', () => {
  let items = []
  items = applyEvent(items, { sessionId: S1, type: 'assistant', message: { role: 'assistant', content: '', toolCalls: [
    { id: 'p1', name: 'update_plan', arguments: { steps: [{ title: '第一步', status: 'doing' }] } },
    { id: 'c1', name: 'list_files', arguments: {} }
  ] } })
  assert.deepEqual(items.map((x) => x.kind), ['plan', 'tool'], '没有内容的消息不占地方')
  items = applyEvent(items, { sessionId: S1, type: 'tool-start', id: 'p1', name: 'update_plan', args: {} })
  items = applyEvent(items, { sessionId: S1, type: 'tool-end', id: 'p1', name: 'update_plan', ok: true, content: '计划更新' })
  assert.equal(items.filter((x) => x.kind === 'plan').length, 1)
  assert.equal(items.filter((x) => x.kind === 'tool').length, 1, 'update_plan 不会多出一行工具')

  items = applyEvent(items, { sessionId: S1, type: 'assistant', message: { role: 'assistant', content: '', toolCalls: [
    { id: 'p2', name: 'update_plan', arguments: { steps: [{ title: '第一步', status: 'done' }] } }
  ] } })
  assert.deepEqual(items.map((x) => x.kind), ['plan', 'tool'], '计划卡原地更新，不会越积越多')
  assert.equal(items[0].steps[0].status, 'done')
})

test('实时事件：任务结束时收尾；系统提示、错误、用量各占一项', () => {
  let items = []
  items = applyEvent(items, { sessionId: S1, type: 'token', text: '正在', channel: 'content' })
  items = applyEvent(items, { sessionId: S1, type: 'assistant', message: { role: 'assistant', content: '正在', toolCalls: [{ id: 'c1', name: 'run_command', arguments: {} }] } })
  items = applyEvent(items, { sessionId: S1, type: 'tool-start', id: 'c1', name: 'run_command', args: {} })
  assert.equal(tool(items, 'c1').status, 'running')
  items = applyEvent(items, { sessionId: S1, type: 'status', status: 'running' })
  assert.equal(tool(items, 'c1').status, 'running', '还在运行：不动')
  items = applyEvent(items, { sessionId: S1, type: 'status', status: 'blocked', detail: '已停止' })
  assert.equal(tool(items, 'c1').status, 'interrupted', '任务停了，没执行完的工具行标成中断')

  items = applyEvent(items, { sessionId: S1, type: 'notice', message: '已创建独立工作树' })
  items = applyEvent(items, { sessionId: S1, type: 'error', message: '出错了' })
  items = applyEvent(items, { sessionId: S1, type: 'compacted', before: 70000, after: 30000, kept: 6, summarized: 12, truncated: 3, summary: '备忘' })
  items = applyEvent(items, { sessionId: S1, type: 'usage', usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 }, cost: { amount: 0.0012, currency: 'CNY', discounted: true, priced: true } })
  assert.deepEqual(items.slice(2).map((x) => x.kind), ['notice', 'error', 'compact', 'usage'])
  assert.equal(items.at(-2).before, 70000)
  assert.equal(items.at(-2).summary, '备忘')
  assert.equal(items.at(-1).cost.amount, 0.0012)
  assert.equal(applyEvent(items, { sessionId: S1, type: 'preview', url: 'http://localhost:5173' }), items, '预览请求不改聊天记录')
})

test('工具行的中文名和重点参数', () => {
  assert.equal(toolLabel('edit_file'), '修改文件')
  assert.equal(toolLabel('某个 MCP 工具'), '某个 MCP 工具', '不认识的工具原样显示名字')
  assert.equal(toolDetail('edit_file', { path: 'src/a.ts', old_text: 'x' }), 'src/a.ts')
  assert.equal(toolDetail('run_command', { command: 'npm test\n&& echo done' }), 'npm test', '多行命令只显示第一行')
  assert.equal(toolDetail('run_command', { command: 'npm test', workdir: 'packages/cost-mcp' }), 'packages/cost-mcp · npm test', '子目录跑的命令带上目录')
  assert.equal(toolDetail('read_output', { task_id: 3, wait_ms: 500 }), '任务 3')
  assert.equal(toolDetail('list_files', {}), '')
  assert.equal(toolLabel('glob'), '查找文件')
  assert.equal(toolDetail('glob', { pattern: 'src/**/*.tsx' }), 'src/**/*.tsx')
  assert.equal(toolLabel('fetch_url'), '抓取网页')
  assert.equal(toolLabel('multi_edit'), '批量修改文件')
  assert.equal(toolDetail('multi_edit', { path: 'src/a.ts', edits: [{}, {}] }), 'src/a.ts')
  assert.equal(toolDetail('fetch_url', { url: 'https://example.com/docs' }), 'https://example.com/docs')
  assert.equal(toolLabel('git_show'), '查看某次提交')
  assert.equal(toolDetail('git_show', {}), 'HEAD', '不填 ref 时工具行也写清看的是 HEAD')
  assert.equal(toolDetail('git_show', { ref: 'abc1234', path: 'src/a.ts' }), 'abc1234 · src/a.ts')
})

// ───────────── 线程路由 ─────────────

test('事件按线程路由：另一个线程的输出绝不混进当前线程', () => {
  let state = boot([info(S1), info(S2)])
  state = run(state, [
    { sessionId: S1, type: 'token', text: '线程一的输出', channel: 'content' },
    { sessionId: S2, type: 'token', text: '线程二的输出', channel: 'content' }
  ])
  // 没加载历史的事件先攒着，不能直接写在旧消息后面
  assert.equal(state.threads[S1].items.length, 0)
  assert.equal(state.threads[S1].pending.length, 1, '历史没加载前，事件先攒着')
  assert.equal(needsHistory(state.threads[S1]), true)

  state = threadsReducer(state, { type: 'history', sessionId: S1, messages: [{ role: 'system', content: 's' }, { role: 'user', content: '旧消息' }] })
  assert.deepEqual(state.threads[S1].items.map((x) => x.kind), ['user', 'assistant'], '加载完历史，再把攒下的事件按顺序补上')
  assert.equal(text(state.threads[S1].items), '线程一的输出')
  assert.equal(state.threads[S2].items.length, 0, '只加载了线程一')

  state = threadsReducer(state, { type: 'history', sessionId: S2, messages: [] })
  assert.equal(text(state.threads[S2].items), '线程二的输出')
  assert.equal(text(state.threads[S1].items), '线程一的输出', '线程一没被影响')
})

test('不认识的线程的事件直接丢掉；审批按线程存', () => {
  let state = boot([info(S1)])
  state = threadsReducer(state, { type: 'history', sessionId: S1, messages: [] })
  const approval = { sessionId: S1, type: 'approval-request', id: 'call-1', name: 'edit_file', args: { path: 'a.js' } }
  const ghost = { sessionId: '不存在的线程', type: 'approval-request', id: 'call-9', name: 'edit_file', args: {} }
  state = run(state, [approval, ghost, { sessionId: '不存在的线程', type: 'token', text: '幽灵输出', channel: 'content' }])
  assert.deepEqual(Object.keys(state.approvals), [S1], '幽灵线程的审批被丢掉')
  assert.equal(state.approvals[S1]?.name, 'edit_file')
  assert.equal(text(state.threads[S1].items), '', '幽灵线程的输出没有写进任何地方')

  state = run(state, [{ sessionId: S1, type: 'status', status: 'running' }])
  assert.equal(state.approvals[S1], undefined, '离开待确认状态后审批卡收起')
})

test('历史还没加载的线程要审批：审批卡立刻出现，不用等历史加载完', () => {
  let state = boot([info(S1)])
  state = threadsReducer(state, { type: 'select', sessionId: S1 })
  state = run(state, [
    { sessionId: S1, type: 'status', status: 'awaiting', detail: '等待你确认：edit_file' },
    { sessionId: S1, type: 'approval-request', id: 'c1', name: 'edit_file', args: { path: 'a.js', old_text: 'a', new_text: 'b' } }
  ])
  assert.equal(needsHistory(state.threads[S1]), true)
  assert.deepEqual(state.approvals[S1], { id: 'c1', name: 'edit_file', args: { path: 'a.js', old_text: 'a', new_text: 'b' } }, '用户现在就能点同意或拒绝')
  assert.equal(state.threads[S1].state.status, 'awaiting')
})

test('应用启动过程中到的事件先攒着，拿到线程列表后重放', () => {
  let state = initialThreadsState
  state = run(state, [
    { type: 'session-created', sessionId: S9, title: '定时任务' },
    { sessionId: S9, type: 'status', status: 'running' },
    { sessionId: S9, type: 'token', text: '开始干活', channel: 'content' },
    { sessionId: S1, type: 'status', status: 'awaiting', detail: '等待你确认：edit_file' },
    { sessionId: S1, type: 'approval-request', id: 'c1', name: 'edit_file', args: { path: 'a.js' } }
  ])
  assert.equal(state.booted, false)
  assert.equal(state.backlog.length, 5)

  state = threadsReducer(state, { type: 'boot', threads: [info(S1)], pinned: [] })
  assert.equal(state.booted, true)
  assert.deepEqual(state.approvals[S1], { id: 'c1', name: 'edit_file', args: { path: 'a.js' } }, '启动时就要审批的任务，审批卡没有丢')
  assert.equal(state.threads[S9].title, '定时任务', '定时任务新建的线程在列表里')
  assert.equal(state.threads[S9].items.length, 0)
  assert.equal(state.threads[S9].pending.length, 2)
  // 主进程是先广播"建了线程"再落盘的：它确认之前别去拉历史，多半拉到空的
  assert.equal(needsHistory(state.threads[S9]), false, '还没等主进程确认')
  state = run(state, [{ sessionId: S9, type: 'thread-updated', thread: info(S9, { title: '定时任务', workspace: '/w' }) }])
  assert.equal(needsHistory(state.threads[S9]), true, '确认之后再去拉')
})

test('定时任务没能启动：撤掉刚加的空线程', () => {
  let state = boot([info(S1)])
  state = threadsReducer(state, { type: 'select', sessionId: S1 })
  state = run(state, [
    { type: 'session-created', sessionId: S9, title: '每日巡检' },
    { sessionId: S9, type: 'thread-removed' }
  ])
  assert.equal(state.threads[S9], undefined)
  assert.deepEqual(state.order, [S1])
  // 用户自己切过去看了：撤掉后回到原来的线程，不会停在一个不存在的线程上
  state = run(state, [
    { type: 'session-created', sessionId: S8, title: '又一个' },
    { sessionId: S8, type: 'thread-removed' }
  ])
  state = threadsReducer(state, { type: 'select', sessionId: S8 })
  assert.equal(state.activeId, S1, '选中一个已经被撤掉的线程：不变')
})

test('列表顺序：置顶在前，其余按最近活动；删除当前线程后切到下一个', () => {
  let state = boot([info('a', { updatedAt: 3 }), info('b', { updatedAt: 1 }), info('c', { updatedAt: 2 })])
  assert.deepEqual(orderedThreads(state).map((t) => t.id), ['a', 'c', 'b'], '按最近更新排')
  state = threadsReducer(state, { type: 'toggle-pin', sessionId: 'b' })
  assert.deepEqual(orderedThreads(state).map((t) => t.id), ['b', 'a', 'c'], '置顶的在前')

  state = threadsReducer(state, { type: 'select', sessionId: 'c' })
  assert.equal(state.activeId, 'c')
  state = threadsReducer(state, { type: 'sent', sessionId: 'b', text: '继续' })
  assert.deepEqual(state.order, ['b', 'a', 'c'], '发消息的线程挪到最前')
  assert.equal(state.threads.b.items.at(-1).text, '继续', '发出的消息立刻出现在界面上')

  state = threadsReducer(state, { type: 'remove', sessionId: 'c' })
  assert.equal(state.activeId, 'b', '删掉当前线程后，切到列表里下一个')
  assert.equal(state.threads.c, undefined)
  state = threadsReducer(state, { type: 'remove', sessionId: 'b' })
  state = threadsReducer(state, { type: 'remove', sessionId: 'a' })
  assert.equal(state.activeId, '')
  assert.deepEqual(orderedThreads(state), [])
})

test('新任务：先在界面上建一个空线程，发消息时按消息起名，主进程定了标题后以它为准', () => {
  let state = boot([info(S1)])
  state = threadsReducer(state, { type: 'create', id: 'new' })
  assert.equal(state.activeId, 'new')
  assert.equal(state.threads.new.title, '新任务')
  assert.equal(needsHistory(state.threads.new), false, '草稿线程没有历史可加载')

  state = threadsReducer(state, { type: 'sent', sessionId: 'new', text: '【定时任务：巡检】\n看看有没有失败的测试' })
  assert.equal(state.threads.new.title, '看看有没有失败的测试', '先按消息起个名字')
  assert.equal(state.threads.new.draft, true)

  state = run(state, [{ sessionId: 'new', type: 'thread-updated', thread: info('new', { title: '每日巡检', workspace: '/w', running: true, updatedAt: 9 }) }])
  assert.equal(state.threads.new.title, '每日巡检')
  assert.equal(state.threads.new.draft, false)
  assert.equal(state.threads.new.workspace, '/w')
  assert.equal(state.threads.new.items.length, 1, 'thread-updated 不动聊天记录')

  // 用户亲手改的标题不被自动生成的覆盖
  state = threadsReducer(state, { type: 'rename', sessionId: 'new', title: '我的巡检' })
  state = run(state, [{ sessionId: 'new', type: 'thread-updated', thread: info('new', { title: '每日巡检' }) }])
  assert.equal(state.threads.new.title, '我的巡检')
})

test('重新回答：撤掉最后一轮的回答、留着用户的话，新生成的内容接在后面；没成功就放回去', () => {
  let state = boot([info(S1)])
  state = threadsReducer(state, { type: 'history', sessionId: S1, messages: [
    { role: 'user', content: '第一问' }, { role: 'assistant', content: '第一答' },
    { role: 'user', content: '第二问' }, { role: 'assistant', content: '第二答' }
  ] })
  const kinds = (items) => items.map((x) => (x.text ? `${x.kind}:${x.text}` : x.kind))
  assert.equal(lastTurnStart(state.threads[S1].items), 2)
  const cut = state.threads[S1].items.slice(3)

  // 撤掉之后新的一轮接在后面：不会留下两份旧回答，用户的话也还在
  state = threadsReducer(state, { type: 'truncate-turn', sessionId: S1 })
  assert.deepEqual(kinds(state.threads[S1].items), ['user:第一问', 'assistant:第一答', 'user:第二问'])
  state = run(state, [{ sessionId: S1, type: 'token', text: '新的第二答', channel: 'content' }])
  assert.deepEqual(kinds(state.threads[S1].items), ['user:第一问', 'assistant:第一答', 'user:第二问', 'assistant:新的第二答'])

  // 没能重新生成：把撤掉的回答放回去
  state = threadsReducer(state, { type: 'truncate-turn', sessionId: S1 })
  state = threadsReducer(state, { type: 'restore-turn', sessionId: S1, items: cut })
  assert.deepEqual(kinds(state.threads[S1].items), ['user:第一问', 'assistant:第一答', 'user:第二问', 'assistant:第二答'])

  // 没有用户消息的记录：什么都不撤
  const only = threadsReducer(boot([info(S2)]), { type: 'history', sessionId: S2, messages: [{ role: 'assistant', content: '只有回答' }] })
  assert.equal(lastTurnStart(only.threads[S2].items), -1)
  assert.equal(threadsReducer(only, { type: 'truncate-turn', sessionId: S2 }), only)
})

test('发送失败：撤掉那条消息并说明原因；排队追问按线程存', () => {
  let state = boot([info(S1)])
  state = threadsReducer(state, { type: 'history', sessionId: S1, messages: [] })
  state = threadsReducer(state, { type: 'sent', sessionId: S1, text: '你好', image: 'data:image/png;base64,x' })
  assert.equal(state.threads[S1].items.at(-1).image, 'data:image/png;base64,x')
  state = threadsReducer(state, { type: 'send-failed', sessionId: S1, text: '你好', error: '请先在设置里填 API Key' })
  assert.deepEqual(state.threads[S1].items.map((x) => x.kind), ['error'], '没发出去的消息撤掉，留下一行原因')
  assert.match(state.threads[S1].items[0].text, /API Key/)

  const followUp = { id: 'f1', sessionId: S1, text: '追问一' }
  state = threadsReducer(state, { type: 'queue', followUp })
  state = threadsReducer(state, { type: 'queue', followUp: { id: 'f2', sessionId: S2, text: '别的线程的' } })
  assert.deepEqual(followUpsOf(state, S1).map((f) => f.text), ['追问一'], '排队追问不会串到别的线程')
  state = threadsReducer(state, { type: 'unqueue', id: 'f1' })
  assert.deepEqual(followUpsOf(state, S1), [])
})

test('未读标记：不看那个线程时它需要你留意了才标；切过去就清掉', () => {
  let state = boot([info(S1), info(S2)])
  state = threadsReducer(state, { type: 'history', sessionId: S1, messages: [] })
  state = threadsReducer(state, { type: 'history', sessionId: S2, messages: [] })
  state = run(state, [
    { sessionId: S2, type: 'status', status: 'running' },
    { sessionId: S1, type: 'status', status: 'awaiting', detail: '等待你确认' }
  ])
  assert.equal(state.threads[S2].unread, false, '刚开始运行不算未读')
  assert.equal(state.threads[S1].unread, false, '正在看的线程不标未读')
  state = run(state, [{ sessionId: S2, type: 'status', status: 'awaiting', detail: '等待你确认：edit_file' }])
  assert.equal(state.threads[S2].unread, true)
  state = threadsReducer(state, { type: 'select', sessionId: S2 })
  assert.equal(state.threads[S2].unread, false)
})

test('跳到下一个需要处理的任务：先在待确认和阻塞的线程之间转，再轮到运行中的', () => {
  let state = boot([
    info('a'), info('b'), info('c', { state: { status: 'running' } }), info('d', { state: { status: 'blocked', detail: '已停止' } }),
    info('e', { state: { status: 'awaiting' } })
  ])
  assert.equal(state.activeId, 'a')
  assert.equal(nextAttention(state)?.id, 'd', '从当前位置往下找：阻塞和待确认的先')
  state = threadsReducer(state, { type: 'select', sessionId: 'd' })
  assert.equal(nextAttention(state)?.id, 'e')
  state = threadsReducer(state, { type: 'select', sessionId: 'e' })
  assert.equal(nextAttention(state)?.id, 'd', '在这两个之间绕圈，不会跳过谁')
  // d、e 都处理完了：轮到运行中的 c
  state = run(state, [{ sessionId: 'd', type: 'status', status: 'done' }, { sessionId: 'e', type: 'status', status: 'done' }])
  assert.equal(nextAttention(state)?.id, 'c')
  // 只剩自己需要处理：留在原地
  state = run(state, [{ sessionId: 'c', type: 'status', status: 'done' }])
  state = threadsReducer(state, { type: 'select', sessionId: 'a' })
  state = run(state, [{ sessionId: 'a', type: 'status', status: 'awaiting', detail: '等待你确认' }])
  assert.equal(nextAttention(state), null, '别的线程都没事：不跳走')
  assert.equal(nextAttention(boot([info('a'), info('b')])), null, '都没有要处理的')
})

test('没加载历史的线程，状态点照样更新；运行计时记得住开始时间', () => {
  let state = boot([info(S1), info(S2)])
  state = threadsReducer(state, { type: 'select', sessionId: S1 })
  state = run(state, [{ sessionId: S2, type: 'status', status: 'running' }])
  assert.equal(state.threads[S2].state.status, 'running', '历史没加载，状态也要变')
  assert.ok(state.threads[S2].state.startedAt > 0)
  assert.equal(state.threads[S2].items.length, 0, '聊天记录没乱写')
  assert.equal(state.threads[S2].unread, false, '刚开始运行不算未读')
  const startedAt = state.threads[S2].state.startedAt

  state = run(state, [{ sessionId: S2, type: 'status', status: 'awaiting', detail: '等待你确认：edit_file' }])
  assert.equal(state.threads[S2].state.status, 'awaiting')
  assert.equal(state.threads[S2].state.detail, '等待你确认：edit_file')
  assert.equal(state.threads[S2].state.startedAt, startedAt, '运行中 → 待确认，开始时间不变')
  assert.equal(state.threads[S2].unread, true, '别的线程等你确认：标未读')

  state = run(state, [{ sessionId: S2, type: 'status', status: 'done' }])
  assert.equal(state.threads[S2].state.endedAt >= startedAt, true)
  assert.equal(state.threads[S2].state.detail, undefined, '结束后不带旧的说明')
})

// ───────────── 快捷键 ─────────────

const key = (over = {}) => ({ key: '', code: '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...over })

test('快捷键对齐 Codex；输入法选字和长按不触发', () => {
  assert.equal(matchShortcut(key({ code: 'KeyN', key: 'n', ctrlKey: true })), 'new-thread')
  assert.equal(matchShortcut(key({ code: 'KeyN', key: 'n', metaKey: true })), 'new-thread', 'macOS 上是 Cmd')
  assert.equal(matchShortcut(key({ code: 'KeyJ', key: 'j', ctrlKey: true })), 'toggle-terminal')
  assert.equal(matchShortcut(key({ code: 'KeyG', key: 'G', ctrlKey: true, shiftKey: true })), 'toggle-review', 'Shift 按下时 key 是大写，按物理键位认')
  assert.equal(matchShortcut(key({ code: 'KeyT', key: 't', ctrlKey: true })), 'toggle-browser')
  assert.equal(matchShortcut(key({ code: 'KeyM', key: 'M', ctrlKey: true, shiftKey: true })), 'focus-model')
  assert.equal(matchShortcut(key({ code: 'Slash', key: '/', ctrlKey: true })), 'show-shortcuts')
  assert.equal(matchShortcut(key({ code: 'Comma', key: ',', ctrlKey: true })), 'open-settings')
  assert.equal(matchShortcut(key({ code: 'KeyO', key: 'o', ctrlKey: true })), 'pick-workspace')
  assert.equal(matchShortcut(key({ code: 'KeyB', key: 'b', ctrlKey: true })), 'toggle-sidebar')
  assert.equal(matchShortcut(key({ code: 'KeyE', key: 'E', ctrlKey: true, shiftKey: true })), 'toggle-files')
  assert.equal(matchShortcut(key({ code: 'KeyK', key: 'k', ctrlKey: true })), 'command-menu')
  assert.equal(matchShortcut(key({ code: 'KeyA', key: 'a', ctrlKey: true, altKey: true })), 'next-attention')

  assert.equal(matchShortcut(key({ code: 'KeyN', key: 'n', ctrlKey: true, isComposing: true })), null, '输入法选字时不触发')
  assert.equal(matchShortcut(key({ code: 'KeyN', key: 'Process', ctrlKey: true })), null)
  assert.equal(matchShortcut(key({ code: 'KeyJ', key: 'j', ctrlKey: true, repeat: true })), null, '长按不连着切换')
  assert.equal(matchShortcut(key({ code: 'KeyG', key: 'g', ctrlKey: true })), null, '少了 Shift 不算')
  assert.equal(matchShortcut(key({ code: 'KeyN', key: 'n', ctrlKey: true, shiftKey: true })), null, '多了 Shift 不算')
  assert.equal(matchShortcut(key({ code: 'KeyN', key: 'n' })), null, '没按修饰键不触发（否则打字就乱套了）')
  assert.equal(matchShortcut(key({ code: 'Enter', key: 'Enter', ctrlKey: true })), null, 'Ctrl+Enter 发送由输入框自己处理')
})

test('快捷键显示：Windows 显示 Ctrl，macOS 显示符号', () => {
  assert.equal(formatKeys('Ctrl+Shift+G', false), 'Ctrl+Shift+G')
  assert.equal(formatKeys('Ctrl+Shift+G', true), '⌘⇧G')
  assert.equal(formatKeys('Ctrl+Alt+A', true), '⌘⌥A')
  assert.equal(formatKeys('Enter', true), '↵')
})

// ───────────── 命令 ─────────────

test('斜杠命令：识别、填入现成的话、给候选', () => {
  const plan = parseCommand('/plan 做个首页')
  assert.equal(plan.command.name, 'plan')
  assert.equal(plan.args, '做个首页')
  assert.equal(parseCommand('  /REVIEW  ').command.name, 'review', '大小写不敏感')
  assert.equal(parseCommand('/不存在的'), null)
  assert.equal(parseCommand('先 /plan 再做'), null, '不是整条命令就不算')
  assert.equal(parseCommand('帮我写 /plan 文档'), null)

  assert.deepEqual(suggestCommands('/').map((c) => c.name).sort(), COMMANDS.map((c) => c.name).sort(), '只打了一个斜杠：列出全部命令')
  assert.deepEqual(suggestCommands('/sc').map((c) => c.name), ['schedule'])
  assert.deepEqual(suggestCommands('/s').map((c) => c.name).sort(), ['schedule', 'settings', 'shortcuts'])
  assert.deepEqual(suggestCommands('/set').map((c) => c.name), ['settings'])
  assert.deepEqual(suggestCommands('帮我 /pl').map((c) => c.name), ['plan'], '词中间也能提示')
  assert.deepEqual(suggestCommands('你好'), [], '没有斜杠不给候选')
  assert.deepEqual(suggestCommands('/plan 做完了', 3).map((c) => c.name), ['plan'], '光标还在命令里')
  assert.deepEqual(suggestCommands('/plan 做完了', '/plan 做完了'.length), [], '光标已经离开命令就不提示了')
  assert.deepEqual(suggestCommands('/xyz'), [], '没有匹配的命令')
})

// ───────────── 定时表单 ─────────────

test('定时表单：本地时间 <-> 时间戳，拒绝不存在的日期', () => {
  const ts = new Date(2026, 11, 14, 9, 30).getTime()
  assert.equal(toLocalInput(ts), '2026-12-14T09:30')
  assert.equal(fromLocalInput('2026-12-14T09:30'), ts)
  assert.ok(Number.isNaN(fromLocalInput('2026-02-30T09:30')), '2 月 30 日')
  assert.ok(Number.isNaN(fromLocalInput('明天')))
  assert.ok(Number.isNaN(fromLocalInput('')))
})

test('定时表单：表单 -> 计划，错误时给出能照着改的提示', () => {
  const now = new Date(2026, 11, 13, 10, 0).getTime()
  const form = emptyForm(now)
  assert.equal(form.kind, 'daily')
  assert.equal(form.time, '09:00')
  assert.equal(form.once, '2026-12-14T09:00', '一次性任务默认明天 9:00')

  assert.deepEqual(scheduleFromForm({ ...form, kind: 'once', once: '2026-12-14T09:00' }, now), { schedule: { kind: 'once', at: '2026-12-14T09:00' } })
  assert.equal(fromLocalInput(scheduleFromForm({ ...form, kind: 'once', once: '2026-12-14T09:00' }, now).schedule.at), new Date(2026, 11, 14, 9).getTime(), '存下来的时间按本地时间理解')
  assert.match(scheduleFromForm({ ...form, kind: 'once', once: '2026-12-13T09:00' }, now).error, /已经过了/)
  assert.match(scheduleFromForm({ ...form, kind: 'once', once: '' }, now).error, /有效/)

  assert.deepEqual(scheduleFromForm({ ...form, kind: 'interval', minutes: '45' }, now), { schedule: { kind: 'interval', minutes: 45 } })
  assert.equal(scheduleFromForm({ ...form, kind: 'interval', minutes: '0' }, now).error, '间隔至少 1 分钟')
  assert.equal(scheduleFromForm({ ...form, kind: 'interval', minutes: 'abc' }, now).error, '间隔至少 1 分钟')
  assert.match(scheduleFromForm({ ...form, kind: 'interval', minutes: '2000' }, now).error, /不能超过 24 小时/)

  assert.deepEqual(scheduleFromForm({ ...form, kind: 'daily', time: '9:5' }, now), { schedule: { kind: 'daily', time: '09:05' } }, '少补零也认')
  assert.match(scheduleFromForm({ ...form, kind: 'daily', time: '25:00' }, now).error, /HH:MM/)
  assert.match(scheduleFromForm({ ...form, kind: 'daily', time: '' }, now).error, /HH:MM/)
  assert.deepEqual(scheduleFromForm({ ...form, kind: 'weekly', weekday: '5', time: '18:00' }, now), { schedule: { kind: 'weekly', weekday: 5, time: '18:00' } })
  assert.match(scheduleFromForm({ ...form, kind: 'weekly', weekday: '', time: '18:00' }, now).error, /哪一天/)
})

test('定时表单：计划 -> 表单，改已有任务时能原样填回去', () => {
  assert.equal(formFromSchedule({ kind: 'daily', time: '21:30' }).time, '21:30')
  assert.equal(formFromSchedule({ kind: 'interval', minutes: 5 }).minutes, '5')
  const weekly = formFromSchedule({ kind: 'weekly', weekday: 0, time: '08:00' })
  assert.equal(weekly.weekday, '0')
  assert.equal(weekly.time, '08:00')
  assert.equal(formFromSchedule({ kind: 'once', at: '2026-12-24T18:00' }).once, '2026-12-24T18:00')
})

// ───────────── 格式化 ─────────────

test('时间、时长、金额的显示', () => {
  const now = new Date(2026, 11, 13, 15, 0).getTime()
  assert.equal(formatTime(new Date(2026, 11, 13, 9, 5).getTime(), now), '09:05')
  assert.equal(formatTime(new Date(2026, 11, 12, 18, 40).getTime(), now), '昨天 18:40')
  assert.equal(formatTime(new Date(2026, 11, 9, 8, 0).getTime(), now), '周三 08:00')
  assert.equal(formatTime(new Date(2026, 0, 3, 8, 0).getTime(), now), '01-03 08:00')
  assert.equal(formatTime(new Date(2025, 11, 3, 8, 0).getTime(), now), '2025-12-03')

  assert.equal(formatElapsed(5), '0:05')
  assert.equal(formatElapsed(754), '12:34')
  assert.equal(formatElapsed(3723), '1:02:03')
  assert.equal(formatMoney(0.0012), '¥0.0012', '很小的金额不显示成 0')
  assert.equal(formatMoney(1.5), '¥1.50')
  assert.equal(formatMoney(0), '¥0')
  assert.equal(formatMoney(2, 'USD'), '$2.00')
  assert.equal(formatTokens(1234), '1,234')
  assert.equal(formatTokens(234_500), '23.4 万', '超过 10 万的换成"万"')
  assert.equal(formatTokens(200_000), '20 万', '整数时不带小数点')
  assert.equal(formatTokens(99_999), '99,999', '10 万以内还是完整数字')
  const long = 'C:\\Users\\someone\\Documents\\projects\\tuforge'
  assert.equal(shortenPath(long, 30), 'C:\\…\\projects\\tuforge', '中间省略，保留盘符和最后两级')
  assert.equal(shortenPath('/home/someone/Documents/projects/tuforge', 30), '/home/…/projects/tuforge', 'POSIX 路径开头的斜杠保留')
  assert.equal(shortenPath(long), long, '没超过上限的路径原样显示')
  assert.equal(shortenPath('C:\\a'), 'C:\\a', '短的路径不省略')
})

test('分叉 insert：新线程插到最前并切过去，重复 insert 只切换不重复建', () => {
  let state = boot([info('a'), info('b')])
  state = threadsReducer(state, { type: 'insert', thread: info('fork1', { title: '任务 a（分叉）' }) })
  assert.equal(state.activeId, 'fork1')
  assert.deepEqual(state.order, ['fork1', 'a', 'b'])
  assert.equal(state.threads.fork1.title, '任务 a（分叉）')
  assert.equal(needsHistory(state.threads.fork1), true, '历史还没拉，切过去时要拉')
  const again = threadsReducer(state, { type: 'insert', thread: info('fork1') })
  assert.deepEqual(again.order, ['fork1', 'a', 'b'], '重复 insert 不产生第二条')
})
