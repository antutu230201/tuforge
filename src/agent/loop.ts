import type { AgentConfig, Message } from './types'
import { compactIfNeeded } from './context/compact'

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

  for (let step = 0; step < config.maxSteps; step++) {
    const compacted = await compactIfNeeded(config.provider, messages, config.compactThreshold)
    if (compacted.compacted) {
      messages = compacted.messages
      onEvent({ type: 'compacted', before: compacted.before, after: compacted.after })
    }
    const reply = await config.provider.chat(messages, config.tools, (text) =>
      onEvent({ type: 'token', text })
    )
    messages.push(reply)
    onEvent({ type: 'assistant', message: reply })

    if (!reply.toolCalls?.length) {
      onEvent({ type: 'done' })
      return messages
    }

    for (const call of reply.toolCalls) {
      const tool = toolMap.get(call.name)
      if (!tool) {
        messages.push({
          role: 'tool',
          content: `未知工具: ${call.name}`,
          toolResult: { toolCallId: call.id, content: 'unknown tool', isError: true }
        })
        continue
      }
      if (tool.requiresApproval && !(await config.approve(call))) {
        messages.push({
          role: 'tool',
          content: '用户拒绝执行该工具',
          toolResult: { toolCallId: call.id, content: 'rejected by user', isError: true }
        })
        continue
      }
      onEvent({ type: 'tool-start', name: call.name, args: call.arguments })
      try {
        const content = await tool.execute(call.arguments)
        messages.push({
          role: 'tool',
          content,
          toolResult: { toolCallId: call.id, content, isError: false }
        })
        onEvent({ type: 'tool-end', name: call.name, ok: true })
      } catch (err) {
        const content = err instanceof Error ? err.message : String(err)
        messages.push({
          role: 'tool',
          content,
          toolResult: { toolCallId: call.id, content, isError: true }
        })
        onEvent({ type: 'tool-end', name: call.name, ok: false })
      }
    }
  }

  onEvent({ type: 'max-steps' })
  return messages
}

export type AgentEvent =
  | { type: 'token'; text: string }
  | { type: 'assistant'; message: Message }
  | { type: 'tool-start'; name: string; args: Record<string, unknown> }
  | { type: 'tool-end'; name: string; ok: boolean }
  | { type: 'compacted'; before: number; after: number }
  | { type: 'done' }
  | { type: 'max-steps' }
