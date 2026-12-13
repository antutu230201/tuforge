// 语音转写：没有麦克风没法真录，这里用合成音频走完整的请求代码路径，
// mock 掉服务商接口，断言 multipart 格式、model 字段和鉴权头都对。
// 真实录音（MediaRecorder 采集 + 真实服务商识别）仍需在有麦克风的机器上验。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { transcribeAudio, transcriptionUrl } from '../src/agent/transcribe.ts'

/** 合成一段 0.5 秒 440Hz 正弦波的 WAV（16kHz 16bit 单声道），当作"录音" */
function syntheticWav() {
  const sampleRate = 16000
  const samples = sampleRate / 2
  const buffer = Buffer.alloc(44 + samples * 2)
  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(36 + samples * 2, 4)
  buffer.write('WAVEfmt ', 8)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20) // PCM
  buffer.writeUInt16LE(1, 22) // 单声道
  buffer.writeUInt32LE(sampleRate, 24)
  buffer.writeUInt32LE(sampleRate * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(samples * 2, 40)
  for (let i = 0; i < samples; i++) {
    buffer.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 12000), 44 + i * 2)
  }
  return new Uint8Array(buffer)
}

const BASE = { baseUrl: 'https://provider.example/v1', apiKey: 'sk-fake-for-test', model: 'whisper-1' }

test('请求格式：POST 到 /audio/transcriptions，multipart 带 file/model/language，Bearer 鉴权', async () => {
  const audio = syntheticWav()
  let seen
  const fetchImpl = async (url, init) => {
    seen = { url, init }
    return { ok: true, status: 200, json: async () => ({ text: '  你好，世界  ' }) }
  }
  const text = await transcribeAudio({ ...BASE, audio, mimeType: 'audio/wav', fetchImpl })
  assert.equal(text, '你好，世界', '结果去空白')
  assert.equal(seen.url, 'https://provider.example/v1/audio/transcriptions')
  assert.equal(seen.init.method, 'POST')
  assert.equal(seen.init.headers.Authorization, 'Bearer sk-fake-for-test')
  assert.equal(seen.init.headers['Content-Type'], undefined, 'multipart 的 Content-Type 交给运行时带 boundary，不能手写')
  assert.ok(seen.init.body instanceof FormData)
  const file = seen.init.body.get('file')
  assert.equal(file.name, 'voice.wav')
  assert.equal(file.type, 'audio/wav')
  assert.equal(file.size, audio.length, '音频字节原样发出')
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), audio)
  assert.equal(seen.init.body.get('model'), 'whisper-1')
  assert.equal(seen.init.body.get('language'), 'zh')
})

test('MediaRecorder 的 webm/opus 录音：文件名扩展名对，model 留空用 whisper-1', async () => {
  let seen
  const fetchImpl = async (url, init) => {
    seen = { url, init }
    return { ok: true, status: 200, json: async () => ({ text: '好' }) }
  }
  await transcribeAudio({ ...BASE, baseUrl: 'https://provider.example/v1///', model: '', audio: syntheticWav(), mimeType: 'audio/webm;codecs=opus', fetchImpl })
  assert.equal(seen.url, 'https://provider.example/v1/audio/transcriptions', '地址尾部斜杠去掉')
  assert.equal(seen.init.body.get('file').name, 'voice.webm')
  assert.equal(seen.init.body.get('model'), 'whisper-1')
  assert.equal(transcriptionUrl('https://x/v1/'), 'https://x/v1/audio/transcriptions')
})

test('服务商没转写接口（404）和其它 HTTP 错误，给出能照着做的提示', async () => {
  const audio = syntheticWav()
  const notFound = async () => ({ ok: false, status: 404, text: async () => 'not found' })
  await assert.rejects(transcribeAudio({ ...BASE, audio, mimeType: 'audio/webm', fetchImpl: notFound }), /没有语音转写接口/)
  const boom = async () => ({ ok: false, status: 500, text: async () => 'server exploded' })
  await assert.rejects(transcribeAudio({ ...BASE, audio, mimeType: 'audio/webm', fetchImpl: boom }), /HTTP 500.*server exploded/)
  const offline = async () => { throw new Error('fetch failed') }
  await assert.rejects(transcribeAudio({ ...BASE, audio, mimeType: 'audio/webm', fetchImpl: offline }), /连不上服务商/)
})

test('识别结果为空、没配置、没录到声音：不发请求就报错', async () => {
  const audio = syntheticWav()
  const empty = async () => ({ ok: true, status: 200, json: async () => ({ text: '   ' }) })
  await assert.rejects(transcribeAudio({ ...BASE, audio, mimeType: 'audio/webm', fetchImpl: empty }), /没听清/)
  let called = false
  const spy = async () => { called = true; return { ok: true, status: 200, json: async () => ({ text: 'x' }) } }
  await assert.rejects(transcribeAudio({ ...BASE, baseUrl: '', audio, mimeType: 'audio/webm', fetchImpl: spy }), /还没配置接口地址/)
  await assert.rejects(transcribeAudio({ ...BASE, apiKey: '', audio, mimeType: 'audio/webm', fetchImpl: spy }), /还没填 API Key/)
  await assert.rejects(transcribeAudio({ ...BASE, audio: new Uint8Array(0), mimeType: 'audio/webm', fetchImpl: spy }), /没录到声音/)
  assert.equal(called, false, '前置检查失败时不发请求')
})
