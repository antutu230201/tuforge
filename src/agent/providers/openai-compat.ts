import type { Message, ModelProvider, Tool, ToolCall } from '../types'

export interface ProviderConfig {
  id: string
  /** OpenAI 兼容接口地址，如 https://dashscope.aliyuncs.com/compatible-mode/v1 */
  baseUrl: string
  apiKey: string
  model: string
  fetchImpl?: typeof fetch
}

export interface Usage {
  promptTokens: number
  completionTokens: number
  totalTokens: number
}

/** 预置服务商：填 apiKey 即可，baseUrl 和默认模型已配好 */
export const PRESETS: Record<string, Omit<ProviderConfig, 'apiKey'>> = {
  bailian: {
    id: 'bailian',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'deepseek-v4.1-flash-1017'
  },
  deepseek: {
    id: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat'
  },
  opencodeGo: {
    id: 'opencode-go',
    baseUrl: 'https://opencode.ai/zen/go/v1',
    model: 'deepseek-v4.1-flash'
  }
}

export class OpenAICompatProvider implements ModelProvider {
  id: string
  lastUsage: Usage | null = null
  signal?: AbortSignal
  totalUsage: Usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 }

  constructor(private config: ProviderConfig) {
    this.id = config.id
  }

  async chat(
    messages: Message[],
    tools: Tool[],
    onToken?: (text: string) => void
  ): Promise<Message> {
    let res: Response | undefined
    let lastErr: unknown
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        res = await (this.config.fetchImpl ?? fetch)(`${this.config.baseUrl}/chat/completions`, {
      signal: this.signal,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.config.apiKey}`
      },
      body: JSON.stringify({
        model: this.config.model,
        messages: messages.map(toApiMessage),
        tools: tools.map((t) => ({
          type: 'function',
          function: { name: t.name, description: t.description, parameters: t.parameters }
        })),
        tool_choice: 'auto',
        stream: Boolean(onToken),
        stream_options: onToken ? { include_usage: true } : undefined
      })
        })
        if (res.ok || res.status < 500) break
        lastErr = new Error(`模型 API 错误 ${res.status}`)
      } catch (e) { lastErr = e; if (this.signal?.aborted) throw e }
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)))
    }
    if (!res) throw new Error('连不上模型服务，请检查网络、接口地址和 API Key（' + (lastErr instanceof Error ? lastErr.message : String(lastErr)) + '）')

    if (!res.ok) {
      const text = await res.text()
      throw new Error(`模型 API 错误 ${res.status}: ${text.slice(0, 500)}`)
    }

    const data = onToken && res.body ? await readStream(res.body, onToken) : ((await res.json()) as ApiResponse)
    if (data.usage) {
      this.lastUsage = {
        promptTokens: data.usage.prompt_tokens,
        completionTokens: data.usage.completion_tokens,
        totalTokens: data.usage.total_tokens
      }
      this.totalUsage.promptTokens += this.lastUsage.promptTokens
      this.totalUsage.completionTokens += this.lastUsage.completionTokens
      this.totalUsage.totalTokens += this.lastUsage.totalTokens
    }

    const msg = data.choices[0]?.message
    if (!msg) throw new Error('模型 API 返回为空')

    const toolCalls: ToolCall[] = (msg.tool_calls ?? []).map((c) => ({
      id: c.id,
      name: c.function.name,
      arguments: safeParse(c.function.arguments)
    }))

    return { role: 'assistant', content: msg.content ?? '', toolCalls }
  }
}

function toApiMessage(m: Message): Record<string, unknown> {
  if (m.role === 'tool' && m.toolResult) {
    return { role: 'tool', tool_call_id: m.toolResult.toolCallId, content: m.content }
  }
  if (m.role === 'assistant' && m.toolCalls?.length) {
    return {
      role: 'assistant',
      content: m.content || null,
      tool_calls: m.toolCalls.map((c) => ({
        id: c.id,
        type: 'function',
        function: { name: c.name, arguments: JSON.stringify(c.arguments) }
      }))
    }
  }
  return { role: m.role, content: m.content }
}

function safeParse(text: string): Record<string, unknown> {
  try {
    return JSON.parse(text) as Record<string, unknown>
  } catch {
    return {}
  }
}

interface ApiResponse {
  choices: Array<{
    message: {
      content: string | null
      tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>
    }
  }>
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number }
}

/** 解析 SSE 流：累积 content 增量回调界面，拼装分片到达的 tool_calls */
async function readStream(
  body: ReadableStream<Uint8Array>,
  onToken: (text: string) => void
): Promise<ApiResponse> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let content = ''
  let usage: ApiResponse['usage']
  const calls = new Map<number, { id: string; name: string; arguments: string }>()

  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed.startsWith('data:')) continue
      const payload = trimmed.slice(5).trim()
      if (payload === '[DONE]') continue
      try {
        const chunk = JSON.parse(payload) as StreamChunk
        if (chunk.usage) usage = chunk.usage
        const delta = chunk.choices?.[0]?.delta
        if (delta?.content) {
          content += delta.content
          onToken(delta.content)
        }
        for (const tc of delta?.tool_calls ?? []) {
          const existing = calls.get(tc.index) ?? { id: '', name: '', arguments: '' }
          if (tc.id) existing.id = tc.id
          if (tc.function?.name) existing.name += tc.function.name
          if (tc.function?.arguments) existing.arguments += tc.function.arguments
          calls.set(tc.index, existing)
        }
      } catch { /* 不完整的分片，跳过 */ }
    }
  }

  return {
    choices: [
      {
        message: {
          content: content || null,
          tool_calls: [...calls.values()].map((c) => ({
            id: c.id || `call_${Math.random().toString(36).slice(2, 10)}`,
            function: { name: c.name, arguments: c.arguments }
          }))
        }
      }
    ],
    usage
  }
}

interface StreamChunk {
  choices?: Array<{
    delta?: {
      content?: string
      tool_calls?: Array<{
        index: number
        id?: string
        function?: { name?: string; arguments?: string }
      }>
    }
  }>
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number }
}
