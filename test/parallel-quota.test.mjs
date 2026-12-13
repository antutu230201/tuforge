// 并行派发汇总、额度估算、任务模板、快捷键自定义、状态总览、压缩明细。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parallelEntry, parallelSiblings, isParallelDone } from '../src/renderer/logic/parallel.ts'
import { quotaStatus, defaultQuotaPlans } from '../src/renderer/logic/quota.ts'
import { builtinTemplates, sanitizeTemplates } from '../src/renderer/logic/templates.ts'
import { comboOf, matchShortcutWith, shortcutConflict, effectiveKeys } from '../src/renderer/logic/shortcuts.ts'
import { statusCounts, matchesStatus, threadsReducer, initialThreadsState } from '../src/renderer/logic/threads.ts'
import { compactIfNeeded } from '../src/agent/context/compact.ts'

const thread = (extra = {}) => ({
  id: 't1', title: '任务', draft: false, customTitle: false, pinned: false, items: [], loaded: true,
  ready: true, pending: [], isolation: 'worktree', createdAt: 1, updatedAt: 1, unread: false, ...extra
})

test('并行汇总：文件去重、token/耗时累加、摘要取最后回复', () => {
  const entry = parallelEntry(thread({
    model: 'spark-x2.6',
    state: { status: 'done', startedAt: 0, endedAt: 5000 },
    items: [
      { kind: 'tool', id: 'a', name: 'edit_file', args: { path: 'src/a.ts' }, status: 'ok' },
      { kind: 'tool', id: 'b', name: 'write_file', args: { path: 'src/a.ts' }, status: 'ok' },
      { kind: 'tool', id: 'c', name: 'read_file', args: { path: 'src/b.ts' }, status: 'ok' },
      { kind: 'usage', id: 'u', usage: { totalTokens: 1200 }, cost: {}, seconds: 9 },
      { kind: 'assistant', id: 'm', text: '  改好了\n跑了测试  ' }
    ]
  }))
  assert.deepEqual(entry.files, ['src/a.ts'])
  assert.equal(entry.toolCalls, 3)
  assert.equal(entry.tokens, 1200)
  assert.equal(entry.seconds, 9)
  assert.equal(entry.summary, '改好了 跑了测试')
})

test('并行组：同组兄弟按创建时间排；全结束才算完成', () => {
  const a = thread({ id: 'a', parallelGroupId: 'g', createdAt: 2 })
  const b = thread({ id: 'b', parallelGroupId: 'g', createdAt: 1 })
  const c = thread({ id: 'c' })
  assert.deepEqual(parallelSiblings([a, b, c], a).map((t) => t.id), ['b', 'a'])
  assert.deepEqual(parallelSiblings([a, b, c], c), [])
  assert.equal(isParallelDone([{ status: 'done' }, { status: 'blocked' }]), true)
  assert.equal(isParallelDone([{ status: 'done' }, { status: 'running' }]), false)
})

test('并行创建线程：带模型和组 id，不抢当前线程', () => {
  let state = threadsReducer(initialThreadsState, { type: 'boot', threads: [], pinned: [] })
  state = threadsReducer(state, { type: 'create', id: 'main' })
  state = threadsReducer(state, { type: 'create', id: 'p1', model: 'm1', parallelGroupId: 'g', select: false })
  assert.equal(state.activeId, 'main')
  assert.equal(state.threads.p1.model, 'm1')
  assert.equal(state.threads.p1.parallelGroupId, 'g')
})

test('额度：80% 提醒、用完、时间进度和预计用量', () => {
  const now = 1_000_000
  const plan = { id: 'x', labelKey: 'quota.bailian', total: 45000, used: 36000, periodStart: now - 15 * 86400000, periodEnd: now + 15 * 86400000 }
  const status = quotaStatus(plan, now)
  assert.equal(status.level, 'warn')
  assert.equal(status.remaining, 9000)
  assert.ok(Math.abs(status.timeRatio - 0.5) < 0.01)
  assert.equal(status.projected, 72000)
  assert.equal(quotaStatus({ ...plan, used: 45000 }, now).level, 'over')
  assert.equal(quotaStatus({ ...plan, used: 100 }, now).level, 'ok')
  assert.equal(defaultQuotaPlans(now).length, 2)
})

test('模板：内置五类中英都有；自定义去重限长', () => {
  assert.equal(builtinTemplates('zh').length, 5)
  assert.ok(builtinTemplates('en').every((t) => t.text && !/[一-鿿]/.test(t.name)))
  const cleaned = sanitizeTemplates([
    { id: '1', name: '我的', text: '做事' },
    { id: '2', name: '我的', text: '重复' },
    { name: '', text: 'x' },
    'junk'
  ])
  assert.equal(cleaned.length, 1)
})

test('快捷键自定义：组合键生成、冲突检测、覆盖后旧键失效', () => {
  const key = (extra) => ({ key: 'n', code: 'KeyN', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, ...extra })
  assert.equal(comboOf(key({ shiftKey: true })), 'Ctrl+Shift+N')
  assert.equal(comboOf({ key: 'Control', code: 'ControlLeft', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false }), null)
  assert.equal(shortcutConflict('new-thread', 'Ctrl+B'), 'toggle-sidebar')
  assert.equal(shortcutConflict('new-thread', 'Ctrl+Shift+N'), null)
  const overrides = { 'new-thread': 'Ctrl+Shift+N' }
  assert.equal(effectiveKeys('new-thread', overrides), 'Ctrl+Shift+N')
  assert.equal(matchShortcutWith(key({ shiftKey: true }), overrides), 'new-thread')
  assert.equal(matchShortcutWith(key({}), overrides), null, '改走后默认 Ctrl+N 不再触发')
  assert.equal(matchShortcutWith(key({}), {}), 'new-thread')
})

test('状态总览计数与过滤', () => {
  const threads = [
    thread({ id: '1', state: { status: 'running' } }),
    thread({ id: '2', state: { status: 'awaiting' } }),
    thread({ id: '3', state: { status: 'done' } }),
    thread({ id: '4' })
  ]
  assert.deepEqual(statusCounts(threads), { all: 4, running: 1, awaiting: 1, done: 1, blocked: 0 })
  assert.equal(matchesStatus(threads[0], 'running'), true)
  assert.equal(matchesStatus(threads[0], 'done'), false)
  assert.equal(matchesStatus(threads[3], 'all'), true)
})

test('压缩明细：截断计数、摘要条数和摘要文本都带出来', async () => {
  const provider = {
    chat: async () => ({ role: 'assistant', content: '这是摘要' })
  }
  const messages = [
    { role: 'system', content: '系统' },
    ...Array.from({ length: 20 }, (_, i) => ({ role: 'tool', content: 'x'.repeat(3000), toolResult: { toolCallId: `c${i}`, content: 'x'.repeat(3000) } })),
    ...Array.from({ length: 6 }, () => ({ role: 'user', content: '继续' }))
  ]
  const result = await compactIfNeeded(provider, messages, 1000)
  assert.equal(result.compacted, true)
  assert.ok(result.truncated > 0)
  assert.ok(result.summarized > 0)
  assert.equal(result.summary, '这是摘要')
  assert.equal(result.kept, 6)
  assert.ok(result.after < result.before)
})
