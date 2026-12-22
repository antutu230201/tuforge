// 多 Agent 并行：同一任务派给多个模型，各自一个线程（独立工作树），完成后并排对比。
// 这里只做汇总算术，派发和合并在 App / 主进程。
import type { ThreadData } from './threads'

export interface ParallelEntry {
  threadId: string
  model: string
  status: string
  /** 改过的文件（edit_file/multi_edit/write_file 去重） */
  files: string[]
  /** 工具调用次数 */
  toolCalls: number
  tokens: number
  seconds: number | null
  /** 最后一条助手回复的摘要 */
  summary: string
}

export function parallelEntry(thread: ThreadData): ParallelEntry {
  const files = new Set<string>()
  let toolCalls = 0
  let tokens = 0
  let seconds: number | null = null
  let summary = ''
  for (const item of thread.items) {
    if (item.kind === 'tool') {
      toolCalls++
      if ((item.name === 'edit_file' || item.name === 'multi_edit' || item.name === 'write_file' || item.name === 'notebook_edit') && typeof item.args.path === 'string') files.add(item.args.path)
    } else if (item.kind === 'usage') {
      tokens += item.usage.totalTokens
      if (item.seconds !== undefined) seconds = (seconds ?? 0) + item.seconds
    } else if (item.kind === 'assistant' && item.text.trim()) {
      summary = item.text.trim().replace(/\s+/g, ' ').slice(0, 160)
    }
  }
  if (seconds === null && thread.state?.startedAt && thread.state?.endedAt) {
    seconds = Math.max(0, Math.round((thread.state.endedAt - thread.state.startedAt) / 1000))
  }
  return {
    threadId: thread.id,
    model: thread.model ?? '',
    status: thread.state?.status ?? 'idle',
    files: [...files],
    toolCalls,
    tokens,
    seconds,
    summary
  }
}

/** 同一并行组的线程（包括自己），按创建时间排 */
export function parallelSiblings(threads: ThreadData[], thread: ThreadData | undefined): ThreadData[] {
  if (!thread?.parallelGroupId) return []
  return threads
    .filter((item) => item.parallelGroupId === thread.parallelGroupId)
    .sort((a, b) => a.createdAt - b.createdAt)
}

export const isParallelDone = (entries: ParallelEntry[]): boolean =>
  entries.length > 0 && entries.every((entry) => entry.status === 'done' || entry.status === 'blocked')
