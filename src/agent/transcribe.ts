// 语音转写：把录音发给 OpenAI 兼容的 /audio/transcriptions 接口。
// 为什么不用浏览器自带的 webkitSpeechRecognition：它在 Chrome 里连的是 Google 的云识别服务，
// Electron 没有那个服务的密钥，接口存在但一调用就报 network 错误（用户机器实测如此）。
// 所以改成 MediaRecorder 录音 + 用户自己服务商的转写接口，Key 只在主进程里用。
export interface TranscribeOptions {
  /** OpenAI 兼容接口地址，如 https://api.openai.com/v1 */
  baseUrl: string
  apiKey: string
  /** 转写模型名，如 whisper-1；不同服务商叫法不同，设置里可改 */
  model: string
  audio: Uint8Array
  mimeType: string
  fetchImpl?: typeof fetch
}

const EXT: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav'
}

export function transcriptionUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/audio/transcriptions`
}

export async function transcribeAudio(options: TranscribeOptions): Promise<string> {
  const { baseUrl, apiKey, model, audio, mimeType } = options
  if (!baseUrl) throw new Error('还没配置接口地址，没法语音转写。先在设置里选好服务商，或用系统输入法的语音输入。')
  if (!apiKey) throw new Error('还没填 API Key，没法语音转写。填好 Key 后再试，或用系统输入法的语音输入。')
  if (!audio.length) throw new Error('没录到声音，再试一次。')
  const form = new FormData()
  const ext = EXT[mimeType.split(';')[0]] ?? 'webm'
  form.append('file', new Blob([audio as BlobPart], { type: mimeType }), `voice.${ext}`)
  form.append('model', model || 'whisper-1')
  form.append('language', 'zh')
  let res: Response
  try {
    res = await (options.fetchImpl ?? fetch)(transcriptionUrl(baseUrl), {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
      signal: AbortSignal.timeout(60_000)
    })
  } catch (e) {
    throw new Error(`语音转写连不上服务商：${e instanceof Error ? e.message : String(e)}`)
  }
  if (!res.ok) {
    const text = (await res.text()).slice(0, 300)
    throw new Error(
      res.status === 404
        ? '当前服务商没有语音转写接口（/audio/transcriptions 返回 404）。换一个支持转写的服务商，或用系统输入法的语音输入。'
        : `语音转写失败（HTTP ${res.status}）：${text}`
    )
  }
  const data = (await res.json()) as { text?: string }
  const text = (data.text ?? '').trim()
  if (!text) throw new Error('没听清，识别结果是空的。再说一次试试。')
  return text
}
