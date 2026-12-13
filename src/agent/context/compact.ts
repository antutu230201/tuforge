import type { Message, ModelProvider } from '../types'

/** 粗估 token：中文约 1 字 1 token，英文约 4 字符 1 token，取保守值 */
export function estimateTokens(messages: Message[]): number {
  let chars = 0
  for (const m of messages) {
    chars += typeof m.content === 'string' ? m.content.length : 1000
    for (const c of m.toolCalls ?? []) chars += JSON.stringify(c.arguments).length
  }
  return Math.ceil(chars / 2)
}

const TOOL_RESULT_KEEP = 500

/**
 * 第一级压缩（零成本）：旧工具输出截断。
 * 工具结果通常最占地方（文件内容、命令输出），但过几轮后只需知道结论。
 */
export function truncateOldToolResults(messages: Message[], keepRecent = 6): Message[] {
  const cutoff = messages.length - keepRecent
  return messages.map((m, i) => {
    if (i < cutoff && m.role === 'tool' && typeof m.content === 'string' && m.content.length > TOOL_RESULT_KEEP) {
      const content = (m.content as string).slice(0, TOOL_RESULT_KEEP) + '\n…[旧工具输出已截断]'
      return { ...m, content, toolResult: m.toolResult ? { ...m.toolResult, content } : undefined }
    }
    return m
  })
}

const SUMMARY_PROMPT = `把下面的编程 agent 对话历史压缩成一份工作备忘，保留：
1. 用户的任务目标和明确要求
2. 已经改过的文件和改动内容
3. 关键发现（代码结构、报错原因、结论）
4. 还没做完的事项
丢弃寒暄和工具输出细节。用中文，条目式，尽量短。`

/**
 * 第二级压缩：让模型把中间历史摘要成备忘。
 * 保留系统提示（固定前缀，保缓存）+ 最近若干条原文，中间换成一条摘要。
 */
export async function summarizeHistory(
  provider: ModelProvider,
  messages: Message[],
  keepRecent = 6
): Promise<{ messages: Message[]; summary: string; summarized: number }> {
  if (messages.length <= keepRecent + 2) return { messages, summary: '', summarized: 0 }
  const system = messages[0]
  const middle = messages.slice(1, -keepRecent)
  const recent = messages.slice(-keepRecent)

  const transcript = middle
    .map((m) => {
      const calls = m.toolCalls?.map((c) => `[调用 ${c.name}]`).join(' ') ?? ''
      return `${m.role}: ${typeof m.content === 'string' ? m.content.slice(0, 1000) : '[图片]'} ${calls}`
    })
    .join('\n')

  const summary = await provider.chat(
    [
      { role: 'system', content: SUMMARY_PROMPT },
      { role: 'user', content: transcript }
    ],
    []
  )

  const text = typeof summary.content === 'string' ? summary.content : ''
  return {
    messages: [system, { role: 'user', content: `## 之前对话的压缩备忘\n${text}` }, ...recent],
    summary: text,
    summarized: middle.length
  }
}

/** 主入口：超阈值才压缩，先便宜后贵 */
export async function compactIfNeeded(
  provider: ModelProvider,
  messages: Message[],
  thresholdTokens = 60_000
): Promise<{
  messages: Message[]
  compacted: boolean
  before: number
  after: number
  /** 保留原文的最近条数 */
  kept: number
  /** 被换成摘要的条数（没走摘要为 0） */
  summarized: number
  /** 被截断的旧工具输出条数 */
  truncated: number
  summary?: string
}> {
  const before = estimateTokens(messages)
  if (before <= thresholdTokens) return { messages, compacted: false, before, after: before, kept: messages.length, summarized: 0, truncated: 0 }

  let next = truncateOldToolResults(messages)
  const truncated = next.filter((m, i) => m !== messages[i]).length
  let summary: string | undefined
  let summarized = 0
  if (estimateTokens(next) > thresholdTokens) {
    const result = await summarizeHistory(provider, next)
    next = result.messages
    summary = result.summary || undefined
    summarized = result.summarized
  }
  return { messages: next, compacted: true, before, after: estimateTokens(next), kept: Math.min(6, next.length), summarized, truncated, summary }
}
