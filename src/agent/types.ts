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
  /** 模型的思考过程（reasoning_content）。只用于展示，不回传给模型 */
  reasoning?: string
}

export interface Tool {
  name: string
  description: string
  parameters: Record<string, unknown> // JSON Schema
  /** 是否需要用户审批后才能执行 */
  requiresApproval: boolean
  /** signal：用户点停止后置为 aborted，长命令应尽快退出 */
  execute: (args: Record<string, unknown>, signal?: AbortSignal) => Promise<string>
}

export interface Usage {
  promptTokens: number
  completionTokens: number
  totalTokens: number
}

export interface ModelProvider {
  id: string
  /**
   * 调用模型，返回完整 assistant 消息。
   * onToken 收到流式正文增量，onReasoning 收到思考过程增量。
   */
  chat: (
    messages: Message[],
    tools: Tool[],
    onToken?: (text: string) => void,
    onReasoning?: (text: string) => void
  ) => Promise<Message>
}

export interface AgentConfig {
  provider: ModelProvider
  tools: Tool[]
  maxSteps: number
  /** 上下文压缩阈值（估算 token），默认 60000 */
  compactThreshold?: number
  /** 审批回调：返回 true 才执行需要审批的工具 */
  approve: (call: ToolCall) => Promise<boolean>
  /** 停止信号：每一步、每个工具执行前后都会检查 */
  signal?: AbortSignal
  /** 历史每变一次就回调，出错或停止时调用方也能拿到当前有效的历史 */
  onHistory?: (messages: Message[]) => void
}
