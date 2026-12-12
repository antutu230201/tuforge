// TuForge agent 引擎核心类型
// 设计原则：手写主循环，不依赖通用 agent 框架；工具与模型解耦。

export interface ToolCall {
  id: string
  name: string
  arguments: Record<string, unknown>
}

export interface ToolResult {
  toolCallId: string
  content: string
  isError: boolean
}

export interface Message {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | Array<{ type: string; text?: string; image_url?: { url: string } }>
  toolCalls?: ToolCall[]
  toolResult?: ToolResult
}

export interface Tool {
  name: string
  description: string
  parameters: Record<string, unknown> // JSON Schema
  /** 是否需要用户审批后才能执行 */
  requiresApproval: boolean
  execute: (args: Record<string, unknown>) => Promise<string>
}

export interface ModelProvider {
  id: string
  /** 调用模型，返回完整 assistant 消息；onToken 收到流式文本增量 */
  chat: (messages: Message[], tools: Tool[], onToken?: (text: string) => void) => Promise<Message>
}

export interface AgentConfig {
  provider: ModelProvider
  tools: Tool[]
  maxSteps: number
  /** 上下文压缩阈值（估算 token），默认 60000 */
  compactThreshold?: number
  /** 审批回调：返回 true 才执行需要审批的工具 */
  approve: (call: ToolCall) => Promise<boolean>
}
