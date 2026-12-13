import type { AgentConfig, Message, ToolCall } from './types'
import { compactIfNeeded } from './context/compact'

/** 用户停止任务时抛出。抛出前会把剩余工具调用补上结果，历史对模型仍然合法。 */
export class AgentAbortedError extends Error {
  constructor() {
    super('任务已停止')
    this.name = 'AgentAbortedError'
  }
}

/** 界面里工具输出的展示上限，完整内容仍进历史 */
const TOOL_RESULT_VIEW = 2000

/**
 * Agent 主循环：思考 → 调工具 → 执行 → 结果回喂 → 再思考
 * 这是 TuForge 的心脏，与界面完全解耦，可独立测试。
 */
export async function runAgent(
  config: AgentConfig,
  history: Message[],
  onEvent: (event: AgentEvent) => void
): Promise<Message[]> {
  let messages = [...history]
  const toolMap = new Map(config.tools.map((t) => [t.name, t]))
  const sync = (): void => config.onHistory?.(messages)
  const pushToolResult = (call: ToolCall, content: string, isError: boolean): void => {
    messages.push({ role: 'tool', content, toolResult: { toolCallId: call.id, content, isError } })
  }
  const abort = (pending: ToolCall[]): never => {
    for (const call of pending) pushToolResult(call, '用户停止了任务', true)
    sync()
    throw new AgentAbortedError()
  }
  const check = (pending: ToolCall[] = []): void => {
    if (config.signal?.aborted) abort(pending)
  }

  for (let step = 0; step < config.maxSteps; step++) {
    check()
    const compacted = await compactIfNeeded(config.provider, messages, config.compactThreshold)
    if (compacted.compacted) {
      messages = compacted.messages
      sync()
      onEvent({ type: 'compacted', before: compacted.before, after: compacted.after, kept: compacted.kept, summarized: compacted.summarized, truncated: compacted.truncated, summary: compacted.summary })
    }

    let reply: Message
    try {
      reply = await config.provider.chat(
        messages,
        config.tools,
        (text) => onEvent({ type: 'token', text }),
        (text) => onEvent({ type: 'reasoning', text })
      )
    } catch (err) {
      // 停止导致的请求中断统一成 AgentAbortedError；其它错误原样抛出
      if (config.signal?.aborted) throw new AgentAbortedError()
      throw err
    }
    check()
    messages.push(reply)
    sync()
    onEvent({ type: 'assistant', message: reply })

    if (!reply.toolCalls?.length) {
      onEvent({ type: 'done' })
      return messages
    }

    const calls = reply.toolCalls
    for (let i = 0; i < calls.length; i++) {
      check(calls.slice(i))
      const call = calls[i]
      const tool = toolMap.get(call.name)
      if (!tool) {
        pushToolResult(call, `未知工具: ${call.name}`, true)
        sync()
        onEvent({ type: 'tool-end', id: call.id, name: call.name, ok: false, content: `未知工具: ${call.name}` })
        continue
      }
      if (tool.requiresApproval) {
        onEvent({ type: 'approval-request', call })
        const ok = await config.approve(call)
        // 停止时挂起的审批一律按未执行处理
        if (config.signal?.aborted) abort(calls.slice(i))
        if (!ok) {
          pushToolResult(call, '用户拒绝执行该工具', true)
          sync()
          onEvent({ type: 'tool-end', id: call.id, name: call.name, ok: false, content: '用户拒绝执行该工具' })
          continue
        }
      }
      check(calls.slice(i))
      onEvent({ type: 'tool-start', call })
      try {
        const content = await tool.execute(call.arguments, config.signal)
        // 工具已经执行完，结果必须进历史，之后再检查停止
        pushToolResult(call, content, false)
        sync()
        onEvent({ type: 'tool-end', id: call.id, name: call.name, ok: true, content: content.slice(0, TOOL_RESULT_VIEW) })
      } catch (err) {
        const content = err instanceof Error ? err.message : String(err)
        pushToolResult(call, content, true)
        sync()
        onEvent({ type: 'tool-end', id: call.id, name: call.name, ok: false, content: content.slice(0, TOOL_RESULT_VIEW) })
      }
    }
  }

  onEvent({ type: 'max-steps' })
  return messages
}

export type AgentEvent =
  | { type: 'token'; text: string }
  | { type: 'reasoning'; text: string }
  | { type: 'assistant'; message: Message }
  | { type: 'approval-request'; call: ToolCall }
  | { type: 'tool-start'; call: ToolCall }
  | { type: 'tool-end'; id: string; name: string; ok: boolean; content: string }
  | { type: 'compacted'; before: number; after: number; kept: number; summarized: number; truncated: number; summary?: string }
  | { type: 'done' }
  | { type: 'max-steps' }
