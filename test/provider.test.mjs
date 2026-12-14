// 推理强度参数 + 语音转写：全用本地 mock fetch 抓请求体，不连任何真实服务商。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { OpenAICompatProvider, effortParams, retryDelayMs } from '../src/agent/providers/openai-compat.ts'
import { transcribeAudio, transcriptionUrl } from '../src/agent/transcribe.ts'

/** 假服务商：记录请求体，返回一句固定回复 */
function mockFetch(bodies, reply = { choices: [{ message: { content: '好' } }] }) {
  return async (url, init) => {
    bodies.push({ url, body: JSON.parse(init.body) })
    return new Response(JSON.stringify(reply), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
}

test('effortParams：各服务商的档位翻译', () => {
  // DeepSeek 官方只认 low/high/max
  assert.deepEqual(effortParams('deepseek', 'low'), { reasoning_effort: 'low', thinking: { type: 'enabled' } })
  assert.deepEqual(effortParams('deepseek', 'medium'), { reasoning_effort: 'high', thinking: { type: 'enabled' } })
  assert.deepEqual(effortParams('deepseek', 'high'), { reasoning_effort: 'max', thinking: { type: 'enabled' } })
  // 百炼另需 enable_thinking
  assert.deepEqual(effortParams('bailian', 'low'), { enable_thinking: true, reasoning_effort: 'low' })
  assert.deepEqual(effortParams('bailian', 'medium'), { enable_thinking: true, reasoning_effort: 'high' })
  assert.deepEqual(effortParams('bailian', 'high'), { enable_thinking: true, reasoning_effort: 'max' })
  // 讯飞 low/medium/high 原样 + thinking 开关
  assert.deepEqual(effortParams('xfyun', 'medium'), { reasoning_effort: 'medium', thinking: { type: 'enabled' } })
  // TokenRhythm / OpenCode Go / 自定义原样
  for (const id of ['tokenrhythm', 'opencode-go', 'custom']) {
    assert.deepEqual(effortParams(id, 'high'), { reasoning_effort: 'high' })
  }
})

test('四档实际发出的请求体：默认不带参数，低/中/高按服务商翻译', async () => {
  for (const [id, expected] of [
    ['bailian', [null, 'low', 'high', 'max']],
    ['deepseek', [null, 'low', 'high', 'max']],
    ['xfyun', [null, 'low', 'medium', 'high']],
    ['tokenrhythm', [null, 'low', 'medium', 'high']]
  ]) {
    const bodies = []
    for (const effort of [undefined, 'low', 'medium', 'high']) {
      const provider = new OpenAICompatProvider({
        id, baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'mock', model: 'm',
        reasoningEffort: effort, fetchImpl: mockFetch(bodies)
      })
      await provider.chat([{ role: 'user', content: 'hi' }], [])
    }
    assert.deepEqual(bodies.map((b) => b.body.reasoning_effort ?? null), expected, id)
    if (id === 'bailian') assert.equal(bodies[1].body.enable_thinking, true)
    if (id === 'deepseek' || id === 'xfyun') assert.deepEqual(bodies[1].body.thinking, { type: 'enabled' })
    assert.equal('enable_thinking' in bodies[0].body, false, `${id} 默认档不带开关`)
  }
})

test('服务商拒绝推理参数时去掉重试一次，之后不再发', async () => {
  const bodies = []
  let calls = 0
  const fetchImpl = async (url, init) => {
    bodies.push(JSON.parse(init.body))
    calls++
    if (calls === 1) return new Response('unknown parameter: enable_thinking', { status: 400 })
    return new Response(JSON.stringify({ choices: [{ message: { content: '好' } }] }), { status: 200 })
  }
  const provider = new OpenAICompatProvider({
    id: 'bailian', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'mock', model: 'm',
    reasoningEffort: 'high', fetchImpl
  })
  let notified = 0
  provider.onEffortRejected = () => notified++
  const msg = await provider.chat([{ role: 'user', content: 'hi' }], [])
  assert.equal(msg.content, '好')
  assert.equal(notified, 1)
  assert.equal(bodies[0].reasoning_effort, 'max')
  assert.equal('reasoning_effort' in bodies[1], false)
  await provider.chat([{ role: 'user', content: 'hi' }], [])
  assert.equal('reasoning_effort' in bodies[2], false, '之后都不再发')
})

test('接口一直不回数据：按超时判定失败，不留着界面转圈', async () => {
  // 模拟"连上了但一个字节都不给"：只有 abort 才会让它失败
  let aborted = 0
  const fetchImpl = (url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => {
      aborted++
      reject(new Error('aborted'))
    })
  })
  const provider = new OpenAICompatProvider({
    id: 'custom', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'mock', model: 'm',
    idleTimeoutMs: 60, fetchImpl
  })
  const started = Date.now()
  await assert.rejects(
    provider.chat([{ role: 'user', content: 'hi' }], [], () => {}),
    /没有返回任何数据/
  )
  const spent = Date.now() - started
  assert.equal(aborted, 1, '超时后不该再重试')
  // 走满三次重试至少要 2+4 秒；这里应该只等一个超时周期
  assert.ok(spent < 2000, `应该在超时后立刻返回，实际 ${spent}ms`)
})

test('流吐了一片就不吭声：同样被判超时，已收到的字不丢', async () => {
  const encoder = new TextEncoder()
  let aborted = 0
  const fetchImpl = async (url, init) => {
    const body = new ReadableStream({
      start(controller) {
        // 先正常吐一个增量，然后保持连接不关（真实的中转站卡住就是这样）
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"你"}}]}\n\n'))
        init.signal.addEventListener('abort', () => {
          aborted++
          controller.error(new Error('aborted'))
        })
      }
    })
    return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
  }
  const provider = new OpenAICompatProvider({
    id: 'custom', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'mock', model: 'm',
    idleTimeoutMs: 80, fetchImpl
  })
  const got = []
  await assert.rejects(
    provider.chat([{ role: 'user', content: 'hi' }], [], (text) => got.push(text)),
    /没有返回任何数据/
  )
  assert.deepEqual(got, ['你'], '超时前收到的增量已经交给界面了')
  assert.equal(aborted, 1)
})

test('用户点停止：报中止，不报超时', async () => {
  const fetchImpl = (url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(new Error('aborted')))
  })
  const provider = new OpenAICompatProvider({
    id: 'custom', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'mock', model: 'm',
    idleTimeoutMs: 5000, fetchImpl
  })
  const controller = new AbortController()
  provider.signal = controller.signal
  const pending = provider.chat([{ role: 'user', content: 'hi' }], [])
  setTimeout(() => controller.abort(), 20)
  await assert.rejects(pending, (err) => !/没有返回任何数据/.test(err.message))
})

test('语音转写：拼地址、发 multipart、解析文字', async () => {
  assert.equal(transcriptionUrl('https://x.example/v1/'), 'https://x.example/v1/audio/transcriptions')
  let seen
  const fetchImpl = async (url, init) => {
    seen = { url, init }
    return new Response(JSON.stringify({ text: ' 你好世界 ' }), { status: 200 })
  }
  const text = await transcribeAudio({
    baseUrl: 'https://x.example/v1', apiKey: 'mock', model: 'whisper-1',
    audio: new Uint8Array([1, 2, 3]), mimeType: 'audio/webm;codecs=opus', fetchImpl
  })
  assert.equal(text, '你好世界')
  assert.equal(seen.url, 'https://x.example/v1/audio/transcriptions')
  assert.equal(seen.init.headers.Authorization, 'Bearer mock')
  assert.equal(seen.init.body.get('model'), 'whisper-1')
  assert.equal(seen.init.body.get('language'), 'zh')
  assert.equal(seen.init.body.get('file').name, 'voice.webm')
})

test('语音转写：没 Key / 服务商没这个接口时给出能看懂的提示', async () => {
  await assert.rejects(
    transcribeAudio({ baseUrl: 'https://x.example/v1', apiKey: '', model: '', audio: new Uint8Array([1]), mimeType: 'audio/webm' }),
    /还没填 API Key/
  )
  await assert.rejects(
    transcribeAudio({
      baseUrl: 'https://x.example/v1', apiKey: 'mock', model: '', audio: new Uint8Array([1]), mimeType: 'audio/webm',
      fetchImpl: async () => new Response('not found', { status: 404 })
    }),
    /没有语音转写接口/
  )
})

test('retryDelayMs：尊重 Retry-After（秒数/日期/上限），没给时退避加抖动', () => {
  const noJitter = () => 0
  assert.equal(retryDelayMs(0, '5', 0, noJitter), 5000)
  assert.equal(retryDelayMs(0, '0', 0, noJitter), 250)
  assert.equal(retryDelayMs(0, '3600', 0, noJitter), 60_000, '等太久封顶 60 秒')
  const now = Date.parse('Wed, 01 Jan 2025 00:00:00 GMT')
  assert.equal(retryDelayMs(0, 'Wed, 01 Jan 2025 00:00:10 GMT', now, noJitter), 10_000)
  assert.equal(retryDelayMs(0, null, 0, noJitter), 2000)
  assert.equal(retryDelayMs(1, 'garbage', 0, noJitter), 4000, '解析不了就走自己的退避')
  assert.equal(retryDelayMs(0, null, 0, () => 1), 2500, '抖动最多 +25%')
})

test('429 带 Retry-After: 0 时快速重试成功；一直限流则报限流且不等满退避', async () => {
  let calls = 0
  const flaky = async () => {
    calls++
    if (calls === 1) return new Response('slow down', { status: 429, headers: { 'Retry-After': '0' } })
    return new Response(JSON.stringify({ choices: [{ message: { content: '好' } }] }), { status: 200 })
  }
  const provider = new OpenAICompatProvider({
    id: 'custom', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'mock', model: 'm', fetchImpl: flaky
  })
  const reply = await provider.chat([{ role: 'user', content: 'hi' }], [])
  assert.equal(reply.content, '好')
  assert.equal(calls, 2)

  calls = 0
  const alwaysLimited = async () => {
    calls++
    return new Response('slow down', { status: 429, headers: { 'Retry-After': '0' } })
  }
  const provider2 = new OpenAICompatProvider({
    id: 'custom', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'mock', model: 'm', fetchImpl: alwaysLimited
  })
  const started = Date.now()
  await assert.rejects(provider2.chat([{ role: 'user', content: 'hi' }], []), /限流（429）/)
  assert.equal(calls, 3)
  assert.ok(Date.now() - started < 3000, '按 Retry-After 等且最后一次不再白等，不该拖到旧退避的 12 秒')
})

test('等 Retry-After 期间点停止：立刻醒来，不等满 30 秒', async () => {
  const limited = async () => new Response('slow down', { status: 429, headers: { 'Retry-After': '30' } })
  const provider = new OpenAICompatProvider({
    id: 'custom', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'mock', model: 'm', fetchImpl: limited
  })
  const controller = new AbortController()
  provider.signal = controller.signal
  const started = Date.now()
  const pending = provider.chat([{ role: 'user', content: 'hi' }], [])
  setTimeout(() => controller.abort(), 50)
  await assert.rejects(pending)
  assert.ok(Date.now() - started < 3000, '停止应打断退避等待')
})
