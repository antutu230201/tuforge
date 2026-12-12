// 运行管理器：按线程隔离的状态机。用离线演示模型驱动真实的 runAgent 和真实工具。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join, basename } from 'node:path'
import { tempDir, initRepo, write, read, commitAll, gitOut, cleanup } from './helpers.mjs'
import { BackgroundTasks } from '../src/agent/background.ts'
import { RunManager } from '../src/main/run-manager.ts'
import { SessionStore } from '../src/main/store.ts'

process.env.TUFORGE_MOCK_DELAY = '0'

const BUGGY = 'function add(a, b) {\n  return a - b\n}\nmodule.exports = { add }\n'
const FIX_PROMPT = 'math.js 里的 add 函数有 bug，修好它'

/** 一个最小的主进程环境：临时目录当 userData，事件都收进数组里 */
function harness(t, { settings: overrides = {}, permissionMode } = {}) {
  const dir = tempDir('tuforge-run-')
  const repo = initRepo(tempDir('tuforge-run-repo-'))
  write(repo, 'math.js', BUGGY)
  commitAll(repo, 'init')
  const store = SessionStore.load(join(dir, 'sessions.json'))
  const background = new BackgroundTasks()
  const events = []
  const state = {
    settings: {
      preset: 'mock',
      baseUrl: '',
      apiKey: '',
      model: 'mock',
      workspace: repo,
      permissionMode: permissionMode ?? 'auto',
      ...overrides
    }
  }
  const runs = new RunManager({
    store,
    settings: () => state.settings,
    emit: (event) => events.push(event),
    worktreeRoot: join(dir, 'worktrees'),
    checkpointRoot: join(dir, 'checkpoints'),
    background,
    openPreview: () => {},
    fetchImpl: fetch,
    costFile: join(dir, 'costs.json')
  })
  // 收尾：断言失败时线程可能还在跑。先全部停掉、等它们收尾，再删临时目录（不然收尾时会往已删除的目录里写文件）
  t.after(async () => {
    for (const thread of runs.threadInfos()) if (thread.running) runs.reset(thread.id)
    await waitIdle(runs)
    await background.stopAll()
    await cleanup(dir)
    await cleanup(repo)
  })
  /** 等某个线程到达指定状态（超时说明卡住了） */
  const waitFor = async (sessionId, status, timeoutMs = 20_000) => {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const hit = events.find((e) => e.sessionId === sessionId && e.type === 'status' && e.status === status)
      if (hit) return hit
      await new Promise((r) => setTimeout(r, 25))
    }
    throw new Error(`等待线程 ${sessionId} 变成 ${status} 超时。事件：${JSON.stringify(events.map((e) => e.type))}`)
  }
  /** 等一轮任务彻底结束（界面看到 usage / status 之后） */
  const waitFinished = async (sessionId, timeoutMs = 20_000) => {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const s = runs.state(sessionId)?.status
      if ((s === 'done' || s === 'blocked') && !runs.isRunning(sessionId)) return s
      await new Promise((r) => setTimeout(r, 25))
    }
    throw new Error('等待任务结束超时')
  }
  /** 逐个审批模式下：把之后冒出来的审批全部放行，直到任务结束 */
  const approveUntilFinished = async (sessionId) => {
    const responded = new Set()
    const deadline = Date.now() + 20_000
    while (Date.now() < deadline) {
      for (const e of of(events, sessionId)) {
        if (e.type === 'approval-request' && !responded.has(e.id)) {
          responded.add(e.id)
          await runs.respondApproval(sessionId, e.id, true)
        }
      }
      if (!runs.isRunning(sessionId)) return runs.state(sessionId)?.status
      await new Promise((r) => setTimeout(r, 25))
    }
    throw new Error('等待任务结束超时')
  }
  return { dir, repo, store, runs, events, state, waitFor, waitFinished, approveUntilFinished }
}
/** 等 runner 把所有线程都收尾 */
const waitIdle = async (runs, timeoutMs = 10_000) => {
  const deadline = Date.now() + timeoutMs
  let snapshot
  while (Date.now() < deadline) {
    snapshot = runs.threadInfos().filter((x) => x.running)
    if (!snapshot.length) return
    await new Promise((r) => setTimeout(r, 25))
  }
  throw new Error(`等待线程结束超时：${snapshot.map((x) => x.id).join(', ')}`)
}

/** 某个线程的事件：线程事件都带 sessionId */
const of = (events, sessionId) => events.filter((e) => e.sessionId === sessionId)
/** 界面里真实的线程 ID 是 UUID */
const SESSION = 'a1b2c3d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d'
/** 模拟老版本：历史直接写进存储，前面没有系统提示 */
const importLegacy = (store, id, messages) => store.update(id, { messages, title: '之前问过的' })

test('跑完一轮：状态 运行中 → 已完成，文件真的被改了，历史落盘', async (t) => {
  const h = harness(t)
  await h.runs.send('s1', FIX_PROMPT, undefined, { title: '修加法' })
  assert.equal(h.runs.isRunning('s1'), true)
  assert.equal(h.runs.state('s1').status, 'running', 'send 返回时已经是运行中')

  const status = await h.waitFinished('s1')
  assert.equal(status, 'done')
  const types = of(h.events, 's1').map((e) => e.type)
  assert.equal(types[0], 'status', '第一个事件是状态')
  assert.ok(types.includes('approval-request') === false, '自动执行模式下没有审批')
  assert.ok(types.includes('tool-start') && types.includes('tool-end'))
  assert.ok(types.includes('token'), '有流式输出')
  assert.equal(types.at(-1), 'status')
  assert.equal(types.at(-2), 'usage', '用量在最终状态之前')
  const usage = of(h.events, 's1').find((e) => e.type === 'usage')
  assert.ok(usage.usage.totalTokens > 0)
  assert.equal(usage.cost.priced, false, '离线演示不记成本')

  // 用 node 真的验证
  const { createRequire } = await import('node:module')
  assert.equal(createRequire(import.meta.url)(join(h.repo, 'math.js')).add(2, 3), 5)
  const saved = h.store.messages('s1')
  assert.equal(saved[0].role, 'system')
  assert.equal(saved[1].role, 'user')
  assert.equal(saved.at(-1).role, 'assistant')
  assert.ok(!saved.some((m) => m.role === 'assistant' && m.toolCalls?.length && !m.toolCalls.every((c) => saved.some((x) => x.toolResult?.toolCallId === c.id))), '历史里没有悬空的工具调用')
  assert.equal(h.store.meta('s1').workspace.replaceAll('\\', '/').toLowerCase(), h.repo.replaceAll('\\', '/').toLowerCase(), '线程绑定了工作区')
})

test('两个线程同时跑：事件各归各的，不会串台', async (t) => {
  const h = harness(t)
  await Promise.all([h.runs.send('a', FIX_PROMPT), h.runs.send('b', '你好')])
  assert.equal(await h.waitFinished('a'), 'done')
  assert.equal(await h.waitFinished('b'), 'done')

  const tokensOf = (id) => of(h.events, id).filter((e) => e.type === 'token' && e.channel === 'content').map((e) => e.text).join('')
  assert.match(tokensOf('a'), /我先看一下项目结构/)
  assert.doesNotMatch(tokensOf('b'), /我先看一下项目结构/, '闲聊线程不会收到另一个线程的输出')
  assert.match(tokensOf('b'), /离线演示模式/)
  assert.ok(of(h.events, 'b').every((e) => e.sessionId === 'b'), '每个事件都带着自己的线程 ID')
  assert.ok(h.store.messages('a').length > 2)
  assert.equal(h.store.messages('b').length, 3, '闲聊线程：系统提示 + 用户 + 回复')
})

test('逐个审批：状态变"待确认"，批准后继续，最终完成', async (t) => {
  const h = harness(t, { permissionMode: 'ask' })
  await h.runs.send('s', FIX_PROMPT)
  await h.waitFor('s', 'awaiting')
  assert.equal(h.runs.state('s').status, 'awaiting')
  const request = of(h.events, 's').find((e) => e.type === 'approval-request')
  assert.equal(request.name, 'edit_file')
  assert.equal(request.args.path.replaceAll('\\', '/'), 'math.js')

  assert.equal(await h.runs.respondApproval('别的线程', request.id, true), false, '不能替别的线程批')
  assert.equal(await h.runs.respondApproval('s', request.id, true), true)
  // 后面的 run_command 还会再要一次审批：逐个放行直到结束
  assert.equal(await h.approveUntilFinished('s'), 'done')
  const statuses = of(h.events, 's').filter((e) => e.type === 'status').map((e) => e.status)
  assert.deepEqual(statuses[0], 'running')
  assert.deepEqual(statuses[1], 'awaiting', '要审批时进入待确认')
  assert.ok(statuses.includes('running'), '批准后回到运行中')
  assert.deepEqual(statuses.at(-1), 'done')
})

test('逐个审批：拒绝改文件，文件保持原样，任务仍会结束', async (t) => {
  const h = harness(t, { permissionMode: 'ask' })
  await h.runs.send('s', FIX_PROMPT)
  await h.waitFor('s', 'awaiting')
  const request = of(h.events, 's').find((e) => e.type === 'approval-request')
  await h.runs.respondApproval('s', request.id, false)
  assert.equal(await h.waitFinished('s'), 'done')
  assert.equal(read(h.repo, 'math.js'), BUGGY, '被拒绝的修改没有落盘')
})

test('审批挂着的时候点停止：不会卡死，状态是"阻塞 / 已停止"，之后还能继续用', async (t) => {
  const h = harness(t, { permissionMode: 'ask' })
  await h.runs.send('s', FIX_PROMPT)
  await h.waitFor('s', 'awaiting')
  assert.equal(h.runs.stop('s'), true)
  assert.equal(await h.waitFinished('s'), 'blocked')
  assert.equal(h.runs.state('s').detail, '已停止')
  assert.ok(of(h.events, 's').some((e) => e.type === 'error' && e.message === '任务已停止'))
  assert.equal(h.runs.stop('s'), false, '已经停了')

  // 停止后同一个线程可以重新发消息
  h.state.settings.permissionMode = 'auto'
  await h.runs.send('s', '再说一句话：你好')
  assert.equal(await h.waitFinished('s'), 'done')
})

test('运行中重复发送被拒绝', async (t) => {
  const h = harness(t)
  await h.runs.send('s', FIX_PROMPT)
  await assert.rejects(h.runs.send('s', '再来一次'), /正在运行中/)
  assert.equal(await h.waitFinished('s'), 'done')
  await h.runs.send('s', '你好')
  assert.equal(await h.waitFinished('s'), 'done')
})

test('重试：撤掉上一轮，重发最后一条用户消息，历史里不会出现重复的消息', async (t) => {
  const h = harness(t)
  await h.runs.send('s', '你好')
  assert.equal(await h.waitFinished('s'), 'done')
  const before = h.store.messages('s').length
  await h.runs.retry('s')
  assert.equal(await h.waitFinished('s'), 'done')
  const after = h.store.messages('s')
  assert.equal(after.filter((m) => m.role === 'user').length, 1, '用户消息只有一条')
  assert.equal(after.length, before)
  await assert.rejects(h.runs.retry('空线程'), /没有可以重试的消息/)
})

test('重试没能启动起来：历史原样还原，不少一轮', async (t) => {
  const h = harness(t, { permissionMode: 'ask' })
  await h.runs.send('s', '你好')
  assert.equal(await h.waitFinished('s'), 'done')
  // 另一轮正卡在审批上：这时点重新回答会被拒绝，已经撤掉的那一轮要放回去
  await h.runs.send('s', FIX_PROMPT)
  await h.waitFor('s', 'awaiting')
  const before = JSON.stringify(h.store.messages('s'))
  await assert.rejects(h.runs.retry('s'), /正在运行中/)
  assert.equal(JSON.stringify(h.store.messages('s')), before, '历史没有被动过')
  assert.equal(h.runs.state('s').status, 'awaiting', '正在跑的那一轮不受影响')
})

test('启动前的检查：没选工作区、没填 Key、目录不存在', async (t) => {
  const h = harness(t, { settings: { workspace: '' } })
  await assert.rejects(h.runs.send('s', '你好'), /请先选择工作区目录/)

  h.state.settings = { ...h.state.settings, workspace: h.repo, preset: 'deepseek', apiKey: '' }
  await assert.rejects(h.runs.send('s', '你好'), /请先在设置里填 API Key/)
  assert.equal(h.runs.isRunning('s'), false, '没启动起来就不该留下运行记录')
  h.state.settings = { ...h.state.settings, preset: 'mock', workspace: join(h.dir, '不存在的目录') }
  await assert.rejects(h.runs.send('s', '你好'), /工作区目录不存在/)
  assert.equal('s' in h.runs.states(), false, '失败的启动不产生状态')
})

test('工作树隔离：改动落在工作树里，主检出不受影响；第二次发送复用同一个工作树', async (t) => {
  const h = harness(t)
  await h.runs.send(SESSION, FIX_PROMPT, undefined, { isolation: 'worktree', title: 'fix add' })
  assert.equal(await h.waitFinished(SESSION), 'done')

  const meta = h.store.meta(SESSION)
  assert.equal(meta.isolation, 'worktree')
  assert.ok(meta.worktree, '元信息里记下了工作树')
  assert.equal(meta.worktree.branch, 'tuforge/a1b2c3-fix-add', '分支名 = tuforge/线程ID前6位-标题')
  assert.equal(read(h.repo, 'math.js'), BUGGY, '主检出没被碰')
  assert.equal(gitOut(h.repo, ['status', '--porcelain']).trim(), '')
  const { createRequire } = await import('node:module')
  assert.equal(createRequire(import.meta.url)(join(meta.worktree.path, 'math.js')).add(2, 3), 5, '工作树里改好了')

  const notices = of(h.events, SESSION).filter((e) => e.type === 'notice')
  assert.equal(notices.length, 1)
  assert.match(notices[0].message, /已创建独立工作树：分支 tuforge\/a1b2c3-fix-add（基于 main）/)
  assert.ok(of(h.events, SESSION).some((e) => e.type === 'worktree'))

  h.events.length = 0
  await h.runs.send(SESSION, '你好')
  assert.equal(await h.waitFinished(SESSION), 'done')
  assert.equal(h.store.meta(SESSION).worktree.path, meta.worktree.path, '复用同一个工作树')
  assert.equal(of(h.events, SESSION).filter((e) => e.type === 'notice').length, 0, '复用时不重复提示')
})

test('工作树隔离：不是 Git 仓库时给出能照做的提示', async (t) => {
  const h = harness(t)
  const plain = tempDir('tuforge-plain-')
  t.after(() => cleanup(plain))
  h.state.settings.workspace = plain
  await assert.rejects(h.runs.send('s', '你好', undefined, { isolation: 'worktree' }), /不是 Git 仓库[\s\S]*git init/)
  assert.equal(h.runs.isRunning('s'), false)
})

test('线程绑定工作区：后来在设置里换了项目，旧线程还在原来的项目里干活', async (t) => {
  const h = harness(t)
  await h.runs.send('s', '你好')
  assert.equal(await h.waitFinished('s'), 'done')
  const other = tempDir('tuforge-other-')
  t.after(() => cleanup(other))
  h.state.settings.workspace = other
  assert.equal(h.runs.workspaceOf('s').workspace, h.repo, '旧线程仍指向原来的项目')
  assert.equal(h.runs.workspaceOf('新线程').workspace, other, '新线程用新的项目')
})

test('agent 调 open_preview：主进程收到预览请求', async (t) => {
  const dir = tempDir('tuforge-run-')
  t.after(() => cleanup(dir))
  const repo = tempDir('tuforge-run-repo-')
  t.after(() => cleanup(repo))
  write(repo, 'index.html', '<h1>hi</h1>')
  const opened = []
  const store = SessionStore.load(join(dir, 'sessions.json'))
  const background = new BackgroundTasks()
  const runs = new RunManager({
    store,
    settings: () => ({ preset: 'mock', baseUrl: '', apiKey: '', model: 'mock', workspace: repo, permissionMode: 'auto' }),
    emit: () => {},
    worktreeRoot: join(dir, 'worktrees'),
    checkpointRoot: join(dir, 'checkpoints'),
    background,
    openPreview: (sessionId, url) => opened.push({ sessionId, url }),
    fetchImpl: fetch
  })
  process.env.TUFORGE_MOCK_PORT = String(24000 + Math.floor(Math.random() * 5000))
  try {
    await runs.send('s', '启动开发服务器并预览页面')
    const deadline = Date.now() + 20_000
    while (Date.now() < deadline && runs.state('s')?.status !== 'done') await new Promise((r) => setTimeout(r, 25))
    assert.equal(runs.state('s')?.status, 'done')
    assert.deepEqual(opened, [{ sessionId: 's', url: `http://localhost:${process.env.TUFORGE_MOCK_PORT}` }])
  } finally {
    delete process.env.TUFORGE_MOCK_PORT
    await background.stopAll()
  }
})

test('删除线程：运行中的先停掉，之后不留任何记录', async (t) => {
  const h = harness(t, { permissionMode: 'ask' })
  await h.runs.send('s', FIX_PROMPT)
  await h.waitFor('s', 'awaiting')
  h.runs.reset('s')
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline && h.runs.isRunning('s')) await new Promise((r) => setTimeout(r, 25))
  assert.equal(h.runs.isRunning('s'), false)
  assert.equal(h.store.has('s'), false, '任务收尾时不会把这个线程又写回去')
  assert.deepEqual(h.runs.states(), {})
})

test('线程目录：标题、thread-updated 事件、列表排序、重命名', async (t) => {
  const h = harness(t)
  assert.deepEqual(h.runs.threadInfos(), [], '还没发过消息时没有线程')

  await h.runs.send('a', '【定时任务：每日巡检】\n看看有没有失败的测试', undefined, { title: '每日巡检' })
  const first = of(h.events, 'a').find((e) => e.type === 'thread-updated')
  assert.ok(first, '第一次发消息时广播线程信息')
  assert.equal(first.thread.title, '每日巡检', '界面给了名字就用它')
  assert.equal(first.thread.workspace, h.repo)
  assert.equal(first.thread.isolation, 'local')
  assert.equal(first.thread.running, true)
  assert.equal(first.thread.state.status, 'running')
  assert.equal(await h.waitFinished('a'), 'done')

  // 没给名字：取消息第一行，去掉定时任务前缀
  await h.runs.send('b', '修一下 math.js 里的加法\n顺便补个测试')
  assert.equal(await h.waitFinished('b'), 'done')
  assert.equal(h.runs.threadInfo('b').title, '修一下 math.js 里的加法')

  // 之后的追问不改标题
  await h.runs.send('b', '换一个完全不同的问题：你好')
  assert.equal(await h.waitFinished('b'), 'done')
  assert.equal(h.runs.threadInfo('b').title, '修一下 math.js 里的加法')

  assert.deepEqual(h.runs.threadInfos().map((x) => x.id), ['b', 'a'], '最近有动静的排在前面')
  assert.equal(h.runs.threadInfo('b').running, false)
  assert.equal(h.runs.threadInfo('b').state.status, 'done')
  assert.equal(h.runs.threadInfo('不存在的线程'), null)

  // 重命名：广播新信息，不改运行状态
  h.events.length = 0
  assert.equal(h.runs.rename('b', '  加法修复  ').title, '加法修复')
  const renamed = h.events.find((e) => e.type === 'thread-updated')
  assert.equal(renamed.sessionId, 'b')
  assert.equal(renamed.thread.title, '加法修复')
  assert.equal(renamed.thread.state.status, 'done')
  assert.throws(() => h.runs.rename('b', '   '), /标题不能为空/)
  assert.throws(() => h.runs.rename('不存在', '名字'), /不存在/)
})

test('老版本导入的历史没有系统提示：接着聊之前自动补在最前面', async (t) => {
  const h = harness(t)
  importLegacy(h.store, 'old', [{ role: 'user', content: '之前问过的' }, { role: 'assistant', content: '之前的回答' }])
  await h.runs.send('old', '你好')
  assert.equal(await h.waitFinished('old'), 'done')
  const roles = h.store.messages('old').map((m) => m.role)
  assert.equal(roles[0], 'system', '系统提示补在最前面')
  assert.deepEqual(roles.slice(0, 3), ['system', 'user', 'assistant'], '旧对话原样保留')
  assert.equal(h.runs.threadInfo('old').title, '之前问过的')
})

test('工作树隔离：中文标题的分支名和目录名保留中文', async (t) => {
  const h = harness(t)
  await h.runs.send(SESSION, FIX_PROMPT, undefined, { isolation: 'worktree', title: '修复加法 bug' })
  assert.equal(await h.waitFinished(SESSION), 'done')
  const { branch, path } = h.store.meta(SESSION).worktree
  assert.equal(branch, 'tuforge/a1b2c3-修复加法-bug')
  assert.ok(basename(path) === 'a1b2c3-修复加法-bug', `目录名保留中文：${basename(path)}`)
})
