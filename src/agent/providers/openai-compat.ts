import type { Message, ModelProvider, Tool, ToolCall, Usage } from '../types'
import type { ReasoningEffort } from '../../shared/types'

export interface ProviderConfig {
  id: string
  /** OpenAI 兼容接口地址，如 https://dashscope.aliyuncs.com/compatible-mode/v1 */
  baseUrl: string
  apiKey: string
  model: string
  /** 推理强度；不传则不发送 reasoning_effort，保持服务商默认行为 */
  reasoningEffort?: ReasoningEffort
  /** 多久没有新数据就判定卡死；默认 90 秒，测试里可以调小 */
  idleTimeoutMs?: number
  fetchImpl?: typeof fetch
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

/**
 * 把界面的低/中/高三档翻译成各服务商认的参数（2026-12-13 查官方文档，未用真实 Key 验证）：
 * - DeepSeek 官方：reasoning_effort 只认 low/high/max（medium 会被映射成 high），思考开关是 thinking.type。
 * - 百炼：DeepSeek 系列同样 low/high/max，另需 enable_thinking 打开思考；Qwen 等预算型模型可能不认，
 *   被拒时走下面的去掉参数重试。
 * - 讯飞星辰 Spark：reasoning_effort low/medium/high，思考开关 thinking.type。
 * - TokenRhythm / OpenCode Go / 自定义：OpenAI 兼容的 reasoning_effort 原样发送。
 */
export function effortParams(providerId: string, effort: ReasoningEffort): Record<string, unknown> {
  if (providerId === 'deepseek') {
    return { reasoning_effort: effort === 'low' ? 'low' : effort === 'medium' ? 'high' : 'max', thinking: { type: 'enabled' } }
  }
  if (providerId === 'bailian') {
    return { enable_thinking: true, reasoning_effort: effort === 'low' ? 'low' : effort === 'medium' ? 'high' : 'max' }
  }
  if (providerId === 'xfyun') {
    return { reasoning_effort: effort, thinking: { type: 'enabled' } }
  }
  return { reasoning_effort: effort }
}

/** 服务商明确表示不认识推理强度参数时，响应体里常见的措辞 */
const EFFORT_REJECTED = /reasoning_effort|enable_thinking|thinking|unknown\s+(parameter|field|property|argument)|unsupported\s+(parameter|field|property)|extra\s+fields|not\s+supported|unrecognized/i

/**
 * 多久没有收到任何新数据就判定这条请求已经死了。
 * 之前没有这层保护：接口挂住（代理断了、中转站不回数据）时 fetch 和 SSE 都永远等下去，
 * 界面就一直是"运行中"，用户只能看着转圈。
 */
const IDLE_TIMEOUT_MS = 90_000

/** 看门狗：每收到一点数据就续一次，超时就中止请求 */
class Watchdog {
  private timer: ReturnType<typeof setTimeout> | null = null
  private fired = false
  private readonly onFire: () => void
  constructor(private readonly controller: AbortController, private readonly ms: number) {
    this.onFire = () => { this.fired = true; controller.abort() }
  }
  /** 有新进展：重新计时 */
  kick(): void {
    this.stop()
    this.timer = setTimeout(this.onFire, this.ms)
  }
  stop(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }
  /** 这次中止是不是超时造成的（区别于用户点停止） */
  get timedOut(): boolean {
    return this.fired
  }
}

export class OpenAICompatProvider implements ModelProvider {
  id: string
  lastUsage: Usage | null = null
  signal?: AbortSignal
  totalUsage: Usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 }
  /** 服务商拒绝了推理强度参数时回调一次，界面据此提示"已按默认档位发送" */
  onEffortRejected?: () => void
  private effortRejected = false

  constructor(private config: ProviderConfig) {
    this.id = config.id
  }

  async chat(
    messages: Message[],
    tools: Tool[],
    onToken?: (text: string) => void,
    onReasoning?: (text: string) => void
  ): Promise<Message> {
    const body = (withEffort: boolean): Record<string, unknown> => ({
      model: this.config.model,
      messages: messages.map(toApiMessage),
      tools: tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.parameters }
      })),
      tool_choice: 'auto',
      stream: Boolean(onToken),
      stream_options: onToken ? { include_usage: true } : undefined,
      ...(withEffort && this.config.reasoningEffort ? effortParams(this.config.id, this.config.reasoningEffort) : {})
    })

    const sendEffort = Boolean(this.config.reasoningEffort) && !this.effortRejected
    // 一次对话用一个自己的 controller：既能把外部"停止"传进来，也能在看门狗超时时掐断
    const controller = new AbortController()
    const relay = (): void => controller.abort()
    this.signal?.addEventListener('abort', relay, { once: true })
    const watchdog = new Watchdog(controller, this.config.idleTimeoutMs ?? IDLE_TIMEOUT_MS)
    try {
      let res = await this.post(body(sendEffort), controller.signal, watchdog)

      // 选了推理强度但服务商返回 400 且点名不认识该参数：去掉参数重试一次，之后都不再发
      if (sendEffort && res.status === 400) {
        const text = await res.text()
        if (EFFORT_REJECTED.test(text)) {
          this.effortRejected = true
          this.onEffortRejected?.()
          res = await this.post(body(false), controller.signal, watchdog)
        } else {
          res = new Response(text, { status: 400 })
        }
      }

      if (!res.ok) {
        const text = await res.text()
        throw new Error(`模型 API 错误 ${res.status}: ${text.slice(0, 500)}`)
      }

      const data = onToken && res.body
        ? await readStream(res.body, onToken, onReasoning, watchdog)
        : ((await res.json()) as ApiResponse)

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
      const reasoning = msg.reasoning_content ?? msg.reasoning ?? undefined

      return { role: 'assistant', content: msg.content ?? '', toolCalls, ...(reasoning ? { reasoning } : {}) }
    } catch (err) {
      // 超时和用户主动停止要分开说：前者是环境问题，后者是用户的选择
      if (watchdog.timedOut && !this.signal?.aborted) {
        throw new Error('模型服务 90 秒没有返回任何数据，已自动中断。请检查接口地址、网络代理和 API Key 是否可达。')
      }
      throw err
    } finally {
      watchdog.stop()
      this.signal?.removeEventListener('abort', relay)
    }
  }

  /** 发请求；网络错误、429、5xx 自动重试，最多 3 次，等待时长尊重服务商的 Retry-After */
  private async post(body: Record<string, unknown>, signal: AbortSignal, watchdog: Watchdog): Promise<Response> {
    let lastErr: unknown
    let lastStatus = 0
    for (let attempt = 0; attempt < 3; attempt++) {
      if (signal.aborted) break
      let retryAfter: string | null = null
      try {
        watchdog.kick()
        const res = await (this.config.fetchImpl ?? fetch)(`${this.config.baseUrl}/chat/completions`, {
          signal,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.config.apiKey}`
          },
          body: JSON.stringify(body)
        })
        if (res.ok || (res.status !== 429 && res.status < 500)) return res
        lastStatus = res.status
        retryAfter = res.headers.get('retry-after')
        lastErr = new Error(`模型 API 错误 ${res.status}`)
      } catch (e) {
        lastErr = e
        // 被中止（用户停止或超时）：没有重试的意义，直接交给上层判断
        if (signal.aborted) throw e
      }
      if (attempt === 2) break // 最后一次失败直接报错，不再白等一轮退避
      // 等待期间停掉看门狗：Retry-After 最长等 60 秒，别被 90 秒空闲判定误杀；
      // 用户点停止则立刻醒来，不用等满退避时长
      watchdog.stop()
      await sleepAbortable(retryDelayMs(attempt, retryAfter), signal)
    }
    if (signal.aborted) throw lastErr ?? new Error('已停止')
    if (lastStatus === 429) throw new Error('模型服务限流（429），自动重试后仍被拒绝，请稍后再试，或换个模型/服务商')
    throw new Error('连不上模型服务，请检查网络、接口地址和 API Key（' + (lastErr instanceof Error ? lastErr.message : String(lastErr)) + '）')
  }
}

/**
 * 重试前等多久：服务商给了 Retry-After（秒数或 HTTP 日期）就按它等，
 * 这是限流时最不惹麻烦的做法（Claude Code / Codex 同样尊重这个头）；
 * 上限 60 秒，超过就当它没给、走自己的退避，免得界面长时间装死。
 * 没给时用 2s/4s 线性退避再加最多 25% 抖动，避免多个任务同一时刻一起重试。
 */
export function retryDelayMs(attempt: number, retryAfter: string | null, now = Date.now(), random: () => number = Math.random): number {
  if (retryAfter) {
    const seconds = Number(retryAfter)
    const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter) - now
    if (Number.isFinite(ms) && ms > 0) return Math.min(ms, 60_000)
    if (ms === 0) return 250
  }
  const base = 2000 * (attempt + 1)
  return Math.round(base + base * 0.25 * random())
}

/** 能被停止信号打断的等待 */
function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const timer = setTimeout(done, ms)
    function done(): void {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    signal.addEventListener('abort', done, { once: true })
  })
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
      reasoning_content?: string | null
      reasoning?: string | null
      tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>
    }
  }>
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number }
}

/** 解析 SSE 流：累积 content 增量回调界面，拼装分片到达的 tool_calls */
async function readStream(
  body: ReadableStream<Uint8Array>,
  onToken: (text: string) => void,
  onReasoning?: (text: string) => void,
  watchdog?: Watchdog
): Promise<ApiResponse> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let content = ''
  let reasoning = ''
  let usage: ApiResponse['usage']
  const calls = new Map<number, { id: string; name: string; arguments: string }>()

  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    // 每收到一片就续命：模型还在吐字就一直等，安静超过阈值就由看门狗掐断
    watchdog?.kick()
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
        // 思考过程：DeepSeek/百炼用 reasoning_content，OpenRouter 等用 reasoning
        const think = delta?.reasoning_content ?? delta?.reasoning
        if (think) {
          reasoning += think
          onReasoning?.(think)
        }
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
          reasoning_content: reasoning || null,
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
      reasoning_content?: string
      reasoning?: string
      tool_calls?: Array<{
        index: number
        id?: string
        function?: { name?: string; arguments?: string }
      }>
    }
  }>
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number }
}
