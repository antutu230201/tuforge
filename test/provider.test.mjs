// 推理强度参数 + 语音转写：全用本地 mock fetch 抓请求体，不连任何真实服务商。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { OpenAICompatProvider, effortParams } from '../src/agent/providers/openai-compat.ts'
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
