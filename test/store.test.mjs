// 主进程的数据落盘：settings.json 与 sessions.json（含旧格式迁移）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir, cleanup } from './helpers.mjs'
import {
  SessionStore, loadSettings, saveSettings, publicSettings, MASKED_KEY, writeFileAtomic, importLegacyThreads
} from '../src/main/store.ts'
import { PLAN_PREFIX, stripPlanPrefix, titleFromMessage } from '../src/shared/title.ts'

function setup(t) {
  const dir = tempDir('tuforge-store-')
  t.after(() => cleanup(dir))
  return dir
}

test('settings：没有文件时用默认值；保存后能读回来', (t) => {
  const file = join(setup(t), 'settings.json')
  const first = loadSettings(file)
  assert.equal(first.preset, 'bailian')
  assert.equal(first.apiKey, '')
  assert.ok(first.baseUrl.includes('dashscope'))

  saveSettings(file, { model: 'my-model', workspace: '/tmp/ws' })
  const second = loadSettings(file)
  assert.equal(second.model, 'my-model')
  assert.equal(second.workspace, '/tmp/ws')
  assert.equal(second.preset, 'bailian', '没改的字段保持原样')
})

test('settings：保存时传的是打码串或空串，要保留原来的 Key；发给界面的是打码后的', (t) => {
  const file = join(setup(t), 'settings.json')
  saveSettings(file, { apiKey: 'sk-real-secret' })
  saveSettings(file, { apiKey: MASKED_KEY, model: 'x' })
  assert.equal(loadSettings(file).apiKey, 'sk-real-secret', '打码串不会覆盖真实 Key')
  saveSettings(file, { apiKey: '' })
  assert.equal(loadSettings(file).apiKey, 'sk-real-secret', '空串也不会清掉 Key')

  const shown = publicSettings(loadSettings(file))
  assert.equal(shown.apiKey, MASKED_KEY)
  assert.equal(shown.model, 'x')
  assert.equal(publicSettings({ ...shown, apiKey: '' }).apiKey, '')
})

test('settings：文件损坏时退回默认值而不是崩溃', (t) => {
  const file = join(setup(t), 'settings.json')
  writeFileSync(file, '{ 坏掉的 JSON')
  assert.equal(loadSettings(file).preset, 'bailian')
})

test('sessions：旧格式 { 线程ID: 消息数组 } 自动迁移，历史一条不少', (t) => {
  const file = join(setup(t), 'sessions.json')
  writeFileSync(file, JSON.stringify({ s1: [{ role: 'user', content: '你好' }], s2: [] }))
  const store = SessionStore.load(file)
  assert.deepEqual(store.messages('s1'), [{ role: 'user', content: '你好' }])
  assert.equal(store.messages('s2').length, 0)
  assert.deepEqual(store.messages('不存在的线程'), [], '不存在的线程给空数组')

  store.update('s1', { meta: { workspace: '/w' } })
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(saved.version, 2, '存回去时是新格式')
  assert.equal(saved.sessions.s1.messages.length, 1)
  assert.equal(saved.sessions.s1.meta.workspace, '/w')
})

test('sessions：上次退出时还在跑的线程，启动后标成"阻塞"', (t) => {
  const file = join(setup(t), 'sessions.json')
  const started = Date.now() - 5000
  writeFileSync(file, JSON.stringify({
    version: 2,
    sessions: {
      running: { messages: [], meta: { state: { status: 'running', startedAt: started } } },
      waiting: { messages: [], meta: { state: { status: 'awaiting', detail: '等待你确认：edit_file' } } },
      finished: { messages: [], meta: { state: { status: 'done', startedAt: 1, endedAt: 2 } } },
      blocked: { messages: [], meta: { state: { status: 'blocked', detail: '达到最大步数' } } }
    }
  }))
  const store = SessionStore.load(file)
  assert.deepEqual(store.states().running, { status: 'blocked', detail: '应用退出时这个任务没有跑完，可以重试', startedAt: started })
  assert.equal(store.states().waiting.status, 'blocked')
  assert.equal(store.states().waiting.detail, '应用退出时这个任务没有跑完，可以重试')
  assert.equal(store.states().finished.status, 'done', '已经结束的不动')
  assert.equal(store.states().blocked.detail, '达到最大步数')
  assert.deepEqual(SessionStore.load(file).states().running.status, 'blocked', '迁移结果已落盘，再启动一次还是阻塞')
})

test('sessions：元信息是合并而不是覆盖；删除线程后不存在', (t) => {
  const file = join(setup(t), 'sessions.json')
  const store = SessionStore.load(file)
  assert.equal(store.has('a'), false)
  assert.deepEqual(store.meta('a'), {}, '没发过消息的线程读元信息得到空对象')
  store.update('a', { meta: { workspace: '/w', isolation: 'worktree' } })
  store.update('a', { meta: { isolation: 'local' } })
  assert.deepEqual(store.meta('a'), { workspace: '/w', isolation: 'local' }, '只改传进来的字段')
  store.update('a', { meta: { worktree: undefined } })
  assert.equal(store.meta('a').worktree, undefined, '显式传 undefined 能把字段清掉')
  assert.equal(store.meta('a').workspace, '/w', '其它字段还在')
  assert.deepEqual(store.ids(), ['a'])
  store.remove('a')
  assert.equal(store.has('a'), false)
  assert.deepEqual(SessionStore.load(file).ids(), [], '删除已落盘')
})

test('sessions：文件损坏时从空开始，不抛错', (t) => {
  const file = join(setup(t), 'sessions.json')
  writeFileSync(file, 'not json at all')
  assert.deepEqual(SessionStore.load(file).ids(), [])
})

test('writeFileAtomic：覆盖写入后没有残留的临时文件', (t) => {
  const dir = setup(t)
  const file = join(dir, 'data.json')
  writeFileAtomic(file, '{"a":1}')
  writeFileAtomic(file, '{"a":2}')
  assert.equal(readFileSync(file, 'utf8'), '{"a":2}')
  assert.deepEqual(readdirSync(dir), ['data.json'])
})

test('线程时间：第一次写入时建，之后只刷新"最近更新"；改名不算更新', (t) => {
  const file = join(setup(t), 'sessions.json')
  const store = SessionStore.load(file)
  store.update('a', { messages: [{ role: 'user', content: '你好' }] })
  const created = store.entry('a').createdAt
  assert.ok(created > 0)
  assert.equal(store.entry('a').updatedAt, created)

  const later = created + 60_000
  const realNow = Date.now
  Date.now = () => later
  try {
    store.update('a', { meta: { workspace: '/w' } })
    assert.equal(store.entry('a').updatedAt, later, '再次写入刷新更新时间')
    assert.equal(store.entry('a').createdAt, created, '创建时间不变')
    store.rename('a', '起了个名字')
    assert.equal(store.entry('a').updatedAt, later, '改名不动更新时间')
    assert.equal(store.entry('a').title, '起了个名字')
  } finally {
    Date.now = realNow
  }
  // 时间跟着落盘，重启后还在
  const again = SessionStore.load(file)
  assert.equal(again.entry('a').createdAt, created)
  assert.equal(again.entry('a').title, '起了个名字')
})

test('旧数据没有时间和标题：读进来时补齐，不抛错', (t) => {
  const dir = setup(t)
  const file = join(dir, 'sessions.json')
  writeFileSync(file, JSON.stringify({
    version: 2,
    sessions: {
      bare: { messages: [{ role: 'user', content: '老会话' }, { role: 'assistant', content: '好的' }] },
      broken: { messages: '不是数组', createdAt: '昨天' },
      empty: {}
    }
  }))
  const mtime = statSync(file).mtimeMs
  const store = SessionStore.load(file)
  assert.equal(store.entry('bare').createdAt, mtime, '时间取文件的修改时间')
  assert.equal(store.entry('bare').updatedAt, mtime)
  assert.equal(store.entry('bare').title, undefined)
  assert.deepEqual(store.messages('broken'), [], '坏掉的 messages 当作空')
  assert.equal(store.entry('broken').createdAt, mtime, '时间不是数字时也退回文件修改时间')
  assert.equal(Number.isFinite(store.entry('empty').createdAt), true)
})

test('导入旧会话：只留用户和助手的发言；已有的线程只补标题', (t) => {
  const file = join(setup(t), 'sessions.json')
  const store = SessionStore.load(file)
  // sessions.json 里已经有一条（给模型看的历史），但没有标题
  store.update('old', { messages: [{ role: 'system', content: '系统提示' }, { role: 'user', content: '之前问过的' }] })

  const added = importLegacyThreads(store, [
    { id: 'old', title: '之前的会话', items: [{ kind: 'user', text: '界面上的记录' }] },
    {
      id: 'new', title: '新会话',
      items: [
        { kind: 'user', text: '修一下登录' },
        { kind: 'tool', text: '🔧 read_file {}' },
        { kind: 'assistant', text: '改好了▍' },
        { kind: 'error', text: '出错了' },
        { kind: 'usage', text: '本次用量' }
      ]
    },
    { id: 'nouser', title: '空的', items: [{ kind: 'assistant', text: '只有一句回复' }] },
    { id: 'notext', title: '', items: [{ kind: 'user', text: '看看这个项目是做什么的，顺便把 README 补上' }] },
    null,
    { id: '', title: '没有 ID', items: [] }
  ])
  assert.equal(added, 2, "只新导入了两条：没有用户发言的不算会话")

  assert.equal(store.entry('old').title, '之前的会话')
  assert.deepEqual(store.messages('old').map((m) => m.role), ['system', 'user'], '已有的线程历史不被界面记录覆盖')

  assert.deepEqual(store.messages('new'), [{ role: 'user', content: '修一下登录' }, { role: 'assistant', content: '改好了' }])
  assert.equal(store.entry('new').title, '修一下登录', '标题还是默认的"新会话"时，从第一条消息推')
  assert.equal(store.entry('notext').title, '看看这个项目是做什么的，顺便把 README 补上')

  // 再导入一次同样的数据：不会重复，也不会把改过的标题冲掉
  store.rename('old', '我自己改的名字')
  assert.equal(importLegacyThreads(store, [{ id: 'old', title: '之前的会话', items: [] }, { id: 'new', title: '新会话', items: [] }]), 0)
  assert.equal(store.entry('old').title, '我自己改的名字')
  assert.equal(store.entry('new').title, '修一下登录')
})

test('标题：取第一行的前 30 个字，去掉"【定时任务】【计划模式】"这类前缀', () => {
  assert.equal(titleFromMessage('修复登录 bug\n再补充一点'), '修复登录 bug')
  assert.equal(titleFromMessage('【定时任务：每日巡检】\n看看有没有失败的测试'), '看看有没有失败的测试')
  assert.equal(titleFromMessage('【计划模式】先列计划。任务：重做首页'), '先列计划。任务：重做首页')
  // 计划模式加的那段固定说明不算标题：标题是用户自己说的那句
  assert.equal(titleFromMessage(`${PLAN_PREFIX}看看这个项目\n顺便说说目录`), '看看这个项目')
  assert.equal(titleFromMessage(PLAN_PREFIX), '新任务')
  assert.equal(stripPlanPrefix(`${PLAN_PREFIX}重做首页`), '重做首页')
  assert.equal(stripPlanPrefix('没有前缀的话'), '没有前缀的话')
  assert.equal(titleFromMessage('   \n  修一下  '), '修一下')
  assert.equal(titleFromMessage(''), '新任务')
  assert.equal(Array.from(titleFromMessage('很长'.repeat(40))).length, 30)
})

test('sessions 分叉：深拷贝历史、只带项目目录和模型，源和分叉互不影响', (t) => {
  const file = join(setup(t), 'sessions.json')
  const store = SessionStore.load(file)
  store.update('src', {
    title: '修登录',
    messages: [
      { role: 'user', content: '修一下登录' },
      { role: 'assistant', content: '看看', toolCalls: [{ id: 'c1', name: 'read_file', arguments: { path: 'a.js' } }] }
    ],
    meta: {
      workspace: '/proj', model: 'deepseek-v4.1-flash-1017', isolation: 'worktree',
      worktree: { path: '/wt', branch: 'tuforge/x', root: '/proj' },
      state: { status: 'done', startedAt: 1, endedAt: 2 }, parallelGroupId: 'g1'
    }
  })

  assert.equal(store.fork('src', 'fork1', '修登录（分叉）'), true)
  assert.equal(store.fork('不存在', 'fork2', 'x'), false, '源不存在不建')
  assert.equal(store.fork('src', 'fork1', 'x'), false, '新 id 已占用不覆盖')

  const forked = store.entry('fork1')
  assert.equal(forked.title, '修登录（分叉）')
  assert.deepEqual(forked.messages, store.messages('src'))
  assert.equal(forked.meta.workspace, '/proj')
  assert.equal(forked.meta.model, 'deepseek-v4.1-flash-1017')
  assert.equal(forked.meta.isolation, 'local', '工作树不共用，分叉回本地目录')
  assert.equal(forked.meta.worktree, undefined)
  assert.equal(forked.meta.state, undefined, '运行状态不带过去')
  assert.equal(forked.meta.parallelGroupId, undefined)

  // 深拷贝：改分叉里的嵌套对象，源不受影响；分叉继续聊也不串到源
  forked.messages[1].toolCalls[0].arguments.path = '改过了.js'
  assert.equal(store.messages('src')[1].toolCalls[0].arguments.path, 'a.js')
  store.update('fork1', { messages: [...store.messages('fork1'), { role: 'user', content: '换个思路' }] })
  assert.equal(store.messages('src').length, 2)
  assert.equal(store.messages('fork1').length, 3)

  // 落盘后重读还在
  const reloaded = SessionStore.load(file)
  assert.equal(reloaded.entry('fork1').title, '修登录（分叉）')
})
