// 云端同步（GitHub Gist）：mock fetch 验证请求形状、冲突判断，以及密钥绝不进同步内容。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { buildSyncPayload, parseSyncPayload, pullSync, pushSync, SYNC_FILE } from '../src/agent/gist-sync.ts'
import { clearGithubToken, loadSettings, publicSettings, saveSettings, MASKED_KEY } from '../src/main/store.ts'
import { tempDir } from './helpers.mjs'

const TOKEN = 'ghp_fake-token-for-test-only'

/** 记录所有请求、按脚本回应的假 fetch */
function fakeFetch(handler) {
  const calls = []
  const impl = async (url, init = {}) => {
    calls.push({ url, method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body ? JSON.parse(init.body) : undefined })
    const { status = 200, data = {} } = handler(calls.at(-1))
    return { ok: status >= 200 && status < 300, status, json: async () => data }
  }
  return { impl, calls }
}

const gistWith = (payload) => ({ id: 'gist123', files: { [SYNC_FILE]: { content: JSON.stringify(payload) } } })
const payloadAt = (updatedAt) => buildSyncPayload({ preset: 'custom', model: 'm1' }, { theme: 'dark', language: 'zh' }, updatedAt)

test('打包按白名单挑字段：apiKey / githubToken / workspace 进不去', () => {
  const payload = buildSyncPayload(
    { preset: 'bailian', baseUrl: 'https://x/v1', model: 'm', apiKey: 'sk-secret', githubToken: TOKEN, workspace: '/home/me/proj', gistId: 'g' },
    { theme: 'dark', language: 'en', fontSize: 16, sidebarCollapsed: true }, 1000)
  assert.deepEqual(payload, {
    version: 1, updatedAt: 1000,
    settings: { preset: 'bailian', baseUrl: 'https://x/v1', model: 'm' },
    prefs: { theme: 'dark', language: 'en', fontSize: 16 }
  })
  assert.doesNotMatch(JSON.stringify(payload), /sk-secret|ghp_/)
})

test('解析远端同样过滤密钥字段；格式不对返回 null', () => {
  const parsed = parseSyncPayload(JSON.stringify({
    version: 1, updatedAt: 5,
    settings: { model: 'm', apiKey: 'sk-planted', githubToken: TOKEN },
    prefs: { theme: 'light', onboarded: true }
  }))
  assert.deepEqual(parsed.settings, { model: 'm' })
  assert.deepEqual(parsed.prefs, { theme: 'light' })
  assert.equal(parseSyncPayload('不是 json'), null)
  assert.equal(parseSyncPayload(JSON.stringify({ version: 2, updatedAt: 5 })), null)
})

test('首次推送：POST 新建私密 Gist，带鉴权头，内容不含密钥', async () => {
  const { impl, calls } = fakeFetch(() => ({ status: 201, data: { id: 'new-gist' } }))
  const payload = payloadAt(2000)
  const result = await pushSync({ token: TOKEN, payload, fetchImpl: impl })
  assert.deepEqual(result, { status: 'ok', gistId: 'new-gist', updatedAt: 2000 })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].method, 'POST')
  assert.equal(calls[0].url, 'https://api.github.com/gists')
  assert.equal(calls[0].headers.Authorization, `Bearer ${TOKEN}`)
  assert.equal(calls[0].body.public, false, '私密 Gist')
  assert.deepEqual(JSON.parse(calls[0].body.files[SYNC_FILE].content), payload)
})

test('再次推送：先 GET 查远端，没冲突才 PATCH', async () => {
  const { impl, calls } = fakeFetch((call) =>
    call.method === 'GET' ? { data: gistWith(payloadAt(1000)) } : { data: { id: 'gist123' } })
  const result = await pushSync({ token: TOKEN, gistId: 'gist123', baseUpdatedAt: 1000, payload: payloadAt(3000), fetchImpl: impl })
  assert.equal(result.status, 'ok')
  assert.deepEqual(calls.map((c) => c.method), ['GET', 'PATCH'])
  assert.equal(calls[1].url, 'https://api.github.com/gists/gist123')
})

test('推送冲突：远端比上次同步新就停下不覆盖；force 才覆盖', async () => {
  const { impl, calls } = fakeFetch((call) =>
    call.method === 'GET' ? { data: gistWith(payloadAt(5000)) } : { data: { id: 'gist123' } })
  const conflict = await pushSync({ token: TOKEN, gistId: 'gist123', baseUpdatedAt: 1000, payload: payloadAt(6000), fetchImpl: impl })
  assert.deepEqual(conflict, { status: 'conflict', gistId: 'gist123', remoteUpdatedAt: 5000 })
  assert.equal(calls.length, 1, '冲突时没有发 PATCH')
  const forced = await pushSync({ token: TOKEN, gistId: 'gist123', baseUpdatedAt: 1000, payload: payloadAt(6000), force: true, fetchImpl: impl })
  assert.equal(forced.status, 'ok')
  assert.equal(calls.at(-1).method, 'PATCH')
})

test('拉取：远端更新、本机没改过就直接应用；两边都改过先报冲突', async () => {
  const { impl } = fakeFetch(() => ({ data: gistWith(payloadAt(5000)) }))
  const ok = await pullSync({ token: TOKEN, gistId: 'gist123', baseUpdatedAt: 1000, localUpdatedAt: 900, fetchImpl: impl })
  assert.equal(ok.status, 'ok')
  assert.equal(ok.payload.settings.model, 'm1')
  assert.equal(ok.updatedAt, 5000)
  const conflict = await pullSync({ token: TOKEN, gistId: 'gist123', baseUpdatedAt: 1000, localUpdatedAt: 4000, fetchImpl: impl })
  assert.deepEqual(conflict, { status: 'conflict', gistId: 'gist123', remoteUpdatedAt: 5000 })
  const forced = await pullSync({ token: TOKEN, gistId: 'gist123', baseUpdatedAt: 1000, localUpdatedAt: 4000, force: true, fetchImpl: impl })
  assert.equal(forced.status, 'ok')
  // 远端比本机旧、本机改过：拉取会盖掉更新的本机设置，也要确认
  const stale = await pullSync({ token: TOKEN, gistId: 'gist123', baseUpdatedAt: 6000, localUpdatedAt: 7000, fetchImpl: impl })
  assert.equal(stale.status, 'conflict')
})

test('错误分类：没 Token / 没 Gist / 401 / 404 / 网络断 / 远端内容坏', async () => {
  assert.deepEqual(await pushSync({ token: '', payload: payloadAt(1), fetchImpl: fakeFetch(() => ({})).impl }),
    { status: 'error', code: 'no-token' })
  assert.deepEqual(await pullSync({ token: TOKEN, fetchImpl: fakeFetch(() => ({})).impl }),
    { status: 'error', code: 'no-gist' })
  const auth = await pullSync({ token: TOKEN, gistId: 'g', fetchImpl: fakeFetch(() => ({ status: 401 })).impl })
  assert.deepEqual(auth, { status: 'error', code: 'auth', httpStatus: 401 })
  const missing = await pullSync({ token: TOKEN, gistId: 'g', fetchImpl: fakeFetch(() => ({ status: 404 })).impl })
  assert.equal(missing.code, 'not-found')
  const bad = await pullSync({ token: TOKEN, gistId: 'g', fetchImpl: fakeFetch(() => ({ data: { id: 'g', files: {} } })).impl })
  assert.equal(bad.code, 'bad-payload')
  const network = await pullSync({
    token: TOKEN, gistId: 'g',
    fetchImpl: async () => { throw new Error('socket hang up') }
  })
  assert.deepEqual(network, { status: 'error', code: 'network' })
})

test('Token 只存本地：界面拿到打码、空保存不清除、专用清除才删；改设置刷新改动时间', () => {
  const file = join(tempDir('tuforge-settings-'), 'settings.json')
  saveSettings(file, { githubToken: TOKEN, model: 'm1' })
  assert.equal(loadSettings(file).githubToken, TOKEN)
  assert.equal(publicSettings(loadSettings(file)).githubToken, MASKED_KEY, '界面只看到打码')
  saveSettings(file, { githubToken: MASKED_KEY, gistId: 'gist123' })
  assert.equal(loadSettings(file).githubToken, TOKEN, '打码回传不覆盖')
  const before = loadSettings(file).settingsUpdatedAt
  assert.ok(before > 0, '改 model 记录了改动时间')
  saveSettings(file, { syncBaseUpdatedAt: 12345 })
  assert.equal(loadSettings(file).settingsUpdatedAt, before, '同步元信息不算本机改动')
  // 拉取应用时对齐改动时间，不被刷新成现在
  saveSettings(file, { model: 'm2', settingsUpdatedAt: 5000, syncBaseUpdatedAt: 5000 })
  assert.equal(loadSettings(file).settingsUpdatedAt, 5000)
  clearGithubToken(file)
  assert.equal(loadSettings(file).githubToken, undefined)
  assert.equal(loadSettings(file).model, 'm2', '清 Token 不动其它设置')
})
