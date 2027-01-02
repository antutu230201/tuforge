// 聊天记录的数据模型，以及"主进程里的历史 / 实时事件 → 聊天记录"的纯函数。
// 不依赖 React 和 Electron，组件只负责把这些项画出来。
import type { ChatEvent, CostInfo } from '../../shared/types'
import type { Message, Usage } from '../../agent/types'
import { t, type Language, type StringKey, type TParams } from '../i18n'

/**
 * 工具调用的进展：
 * queued 已提出还没开始；awaiting 等用户确认；running 执行中；
 * ok 成功；error 失败；denied 被用户拒绝；interrupted 任务停止时还没执行完
 */
export type ToolStatus = 'queued' | 'awaiting' | 'running' | 'ok' | 'error' | 'denied' | 'interrupted'

export interface PlanStep {
  title: string
  status: 'pending' | 'doing' | 'done'
}

export interface ToolItem {
  kind: 'tool'
  id: string
  name: string
  args: Record<string, unknown>
  status: ToolStatus
  output?: string
}

export type ChatItem =
  | { kind: 'user'; id: string; text: string; image?: string }
  | { kind: 'assistant'; id: string; text: string; reasoning?: string; streaming?: boolean }
  | ToolItem
  /** 任务计划清单。线程里只有一张，每次 update_plan 都更新它 */
  | { kind: 'plan'; id: string; steps: PlanStep[] }
  /** 系统提示："已创建工作树""上下文已压缩"之类 */
  | { kind: 'notice'; id: string; text: string; messageKey?: StringKey; messageParams?: TParams }
  | { kind: 'error'; id: string; text: string }
  | { kind: 'usage'; id: string; usage: Usage; cost: CostInfo; seconds?: number }
  /** 上下文压缩后，较早的对话被换成的一条备忘 */
  | { kind: 'summary'; id: string; text: string }
  /** 压缩发生时的可视化卡：前后 token、保留了什么、摘要可展开 */
  | { kind: 'compact'; id: string; before: number; after: number; kept: number; summarized: number; truncated: number; summary?: string }

const SUMMARY_PREFIX = '## 之前对话的压缩备忘'
const DENIED_TEXT = '用户拒绝执行该工具'
const STOPPED_TEXT = '用户停止了任务'

let seq = 0
const nextId = (prefix: string): string => `${prefix}${(++seq).toString(36)}`

/** 取消息里的文字部分（带图片的消息 content 是数组） */
export function textOf(content: Message['content']): string {
  return typeof content === 'string' ? content : (content.find((part) => part.type === 'text')?.text ?? '')
}

const imageOf = (content: Message['content']): string | undefined =>
  typeof content === 'string' ? undefined : content.find((part) => part.type === 'image_url')?.image_url?.url

/** 计划步骤的容错解析：模型给的格式不一定是标准的 */
export function planSteps(args: Record<string, unknown> | undefined): PlanStep[] {
  if (!Array.isArray(args?.steps)) return []
  const steps: PlanStep[] = []
  for (const raw of args.steps) {
    const title = raw && typeof raw === 'object' ? String((raw as { title?: unknown }).title ?? '').trim() : ''
    if (!title) continue
    const status = (raw as { status?: unknown }).status
    steps.push({ title, status: status === 'doing' || status === 'done' ? status : 'pending' })
  }
  return steps
}

/** 引擎里判断"这一下该不该画成工具行" */
const isPlanCall = (name: string): boolean => name === 'update_plan'

const withStatus = (item: ToolItem, status: ToolStatus, output?: string): ToolItem =>
  ({ ...item, status, ...(output !== undefined ? { output } : {}) })

/** 替换或追加指定 id 的工具行 */
function setTool(items: ChatItem[], item: ToolItem): ChatItem[] {
  const index = items.findIndex((x) => x.kind === 'tool' && x.id === item.id)
  return index < 0 ? [...items, item] : items.map((x, i) => (i === index ? item : x))
}

function findTool(items: ChatItem[], id: string): ToolItem | undefined {
  return items.find((x) => x.kind === 'tool' && x.id === id) as ToolItem | undefined
}

/** 更新计划卡：没有就新建。返回原数组表示没变化 */
export function updatePlan(items: ChatItem[], args: Record<string, unknown> | undefined): ChatItem[] {
  const steps = planSteps(args)
  if (!steps.length) return items
  const index = items.findIndex((x) => x.kind === 'plan')
  if (index < 0) return [...items, { kind: 'plan', id: nextId('p'), steps }]
  return items.map((x, i) => (i === index ? { ...x, steps } : x))
}

/** 把主进程存的历史消息变成聊天记录 */
export function itemsFromMessages(messages: Message[]): ChatItem[] {
  const items: ChatItem[] = []
  const tools = new Map<string, ToolItem>()
  for (const message of messages) {
    if (message.role === 'system') continue
    if (message.role === 'user') {
      const text = textOf(message.content)
      const image = imageOf(message.content)
      // 压缩后的历史里，较早的对话被换成了一条备忘：画成摘要卡，不要当成用户气泡
      if (text.startsWith(SUMMARY_PREFIX)) {
        items.push({ kind: 'summary', id: nextId('s'), text: text.slice(SUMMARY_PREFIX.length).trim() })
      } else if (text || image) {
        items.push({ kind: 'user', id: nextId('u'), text, ...(image ? { image } : {}) })
      }
    } else if (message.role === 'assistant') {
      const text = textOf(message.content)
      if (text || message.reasoning) {
        items.push({ kind: 'assistant', id: nextId('a'), text, ...(message.reasoning ? { reasoning: message.reasoning } : {}) })
      }
      for (const call of message.toolCalls ?? []) {
        if (isPlanCall(call.name)) {
          items.splice(0, items.length, ...updatePlan(items, call.arguments))
          continue
        }
        // 结果在后面的 tool 消息里；一直没有结果说明那次任务被中断了
        const item: ToolItem = { kind: 'tool', id: call.id, name: call.name, args: call.arguments ?? {}, status: 'interrupted' }
        items.push(item)
        tools.set(call.id, item)
      }
    } else if (message.role === 'tool' && message.toolResult) {
      const { toolCallId, content, isError } = message.toolResult
      const existing = tools.get(toolCallId)
      const failed: ToolStatus = !isError ? 'ok' : content === DENIED_TEXT ? 'denied' : content === STOPPED_TEXT ? 'interrupted' : 'error'
      if (existing) Object.assign(existing, { status: failed, output: content })
      else {
        // 结果找不到对应的调用（比如被压缩掉的旧历史）：也把它画出来
        const item: ToolItem = { kind: 'tool', id: toolCallId || nextId('t'), name: '', args: {}, status: failed, output: content }
        items.push(item)
      }
    }
  }
  return items
}

/** 把一条实时事件并入聊天记录。没变化时返回原数组 */
export function applyEvent(items: ChatItem[], event: ChatEvent): ChatItem[] {
  switch (event.type) {
    case 'token': {
      const last = items[items.length - 1]
      if (last?.kind === 'assistant' && last.streaming) {
        return items.map((x, i) =>
          i === items.length - 1
            ? event.channel === 'reasoning'
              ? { ...last, reasoning: (last.reasoning ?? '') + event.text }
              : { ...last, text: last.text + event.text }
            : x
        )
      }
      return [
        ...items,
        event.channel === 'reasoning'
          ? { kind: 'assistant', id: nextId('a'), text: '', reasoning: event.text, streaming: true }
          : { kind: 'assistant', id: nextId('a'), text: event.text, streaming: true }
      ]
    }
    case 'assistant': {
      // 这条消息说完了：以主进程给的完整内容为准
      const last = items[items.length - 1]
      let next = items
      const text = textOf(event.message.content)
      if (last?.kind === 'assistant' && last.streaming) {
        const reasoning = last.reasoning ?? event.message.reasoning
        next = text || reasoning
          ? items.map((x, i) => (i === items.length - 1 ? { ...last, text, reasoning, streaming: false } : x))
          : items.slice(0, -1)
      }
      // 工具调用先登记上（带参数），之后的事件只负责更新它们的状态
      for (const call of event.message.toolCalls ?? []) {
        if (isPlanCall(call.name)) {
          next = updatePlan(next, call.arguments)
          continue
        }
        const existing = findTool(next, call.id)
        if (!existing) next = [...next, { kind: 'tool', id: call.id, name: call.name, args: call.arguments ?? {}, status: 'queued' }]
      }
      return next
    }
    case 'approval-request':
    case 'tool-start': {
      const existing = findTool(items, event.id)
      if (event.name && isPlanCall(event.name)) return items
      if (existing) return existing.status === (event.type === 'tool-start' ? 'running' : 'awaiting') ? items : setTool(items, withStatus(existing, event.type === 'tool-start' ? 'running' : 'awaiting'))
      // 没见到登记（比如事件重放时缺了 assistant）：按事件里的信息建一行
      return [...items, { kind: 'tool', id: event.id, name: event.name, args: event.args ?? {}, status: event.type === 'tool-start' ? 'running' : 'awaiting' }]
    }
    case 'tool-end': {
      if (event.name && isPlanCall(event.name)) return items
      const status: ToolStatus = event.ok ? 'ok' : event.content === DENIED_TEXT ? 'denied' : 'error'
      const existing = findTool(items, event.id)
      if (existing) return existing.status === status && existing.output === event.content ? items : setTool(items, withStatus(existing, status, event.content))
      return [...items, { kind: 'tool', id: event.id, name: event.name, args: {}, status, output: event.content }]
    }
    case 'notice':
      return [...items, { kind: 'notice', id: nextId('n'), text: event.message }]
    case 'error':
      return [...items, { kind: 'error', id: nextId('e'), text: event.message }]
    case 'compacted':
      return [...items, { kind: 'compact', id: nextId('n'), before: event.before, after: event.after, kept: event.kept ?? 6, summarized: event.summarized ?? 0, truncated: event.truncated ?? 0, summary: event.summary }]
    case 'usage':
      return [...items, { kind: 'usage', id: nextId('c'), usage: event.usage, cost: event.cost }]
    case 'status':
      // 还在运行：什么都不动（模型可能还在输出）
      if (event.status === 'running') return items
      // 等审批或这一轮结束了：正在输出的消息到这里为止
      return settle(items, event.status !== 'awaiting')
    default:
      return items
  }
}

/** 一轮停下时的收尾：正在输出的消息定稿；finished 时，没执行完的工具行标成中断 */
function settle(items: ChatItem[], finished: boolean): ChatItem[] {
  let changed = false
  const next = items.map((item) => {
    if (item.kind === 'assistant' && item.streaming) {
      changed = true
      return { ...item, streaming: false }
    }
    if (finished && item.kind === 'tool' && (item.status === 'running' || item.status === 'queued' || item.status === 'awaiting')) {
      changed = true
      return { ...item, status: 'interrupted' as ToolStatus }
    }
    return item
  })
  return changed ? next : items
}

export const isActive = (status: string | undefined): boolean => status === 'running' || status === 'awaiting'

const TOOL_LABEL_KEYS: Record<string, StringKey> = {
  list_files: 'tool.listFiles',
  glob: 'tool.glob',
  read_file: 'tool.readFile',
  grep: 'tool.grep',
  edit_file: 'tool.editFile',
  multi_edit: 'tool.multiEdit',
  notebook_edit: 'tool.notebookEdit',
  write_file: 'tool.writeFile',
  git_status: 'tool.gitStatus',
  git_diff: 'tool.gitDiff',
  git_log: 'tool.gitLog',
  git_show: 'tool.gitShow',
  run_command: 'tool.runCommand',
  read_output: 'tool.readOutput',
  stop_task: 'tool.stopTask',
  open_preview: 'tool.openPreview',
  fetch_url: 'tool.fetchUrl',
  update_plan: 'tool.updatePlan',
  spawn_agent: 'tool.spawnAgent'
}

/** 工具行的名字（不认识的工具原样显示名字，比如 MCP 工具） */
export const toolLabel = (name: string, lang: Language = 'zh'): string =>
  TOOL_LABEL_KEYS[name] ? t(lang, TOOL_LABEL_KEYS[name]) : name

/** 工具行后面跟的重点参数：路径、命令、搜索词…… */
export function toolDetail(name: string, args: Record<string, unknown>, lang: Language = 'zh'): string {
  switch (name) {
    case 'edit_file':
    case 'multi_edit':
    case 'write_file':
    case 'read_file':
      return String(args.path ?? '')
    case 'notebook_edit':
      return args.cell_number !== undefined ? `${String(args.path ?? '')} · #${String(args.cell_number)}` : String(args.path ?? '')
    case 'run_command': {
      const first = String(args.command ?? '').split('\n')[0]
      // 在子目录跑的命令把目录带上：只看命令本身分不清是在哪个子包里跑的测试
      return args.workdir ? `${String(args.workdir)} · ${first}` : first
    }
    case 'grep':
    case 'glob':
      return String(args.pattern ?? '')
    case 'list_files':
      return args.dir ? String(args.dir) : ''
    case 'git_show': {
      // 默认看 HEAD 也要写出来，不然工具行看不出看的是哪次提交
      const ref = args.ref ? String(args.ref) : 'HEAD'
      return args.path ? `${ref} · ${String(args.path)}` : ref
    }
    case 'read_output':
    case 'stop_task':
      return args.task_id !== undefined ? t(lang, 'tool.taskId', { id: String(args.task_id) }) : ''
    case 'open_preview':
    case 'fetch_url':
      return String(args.url ?? '')
    default:
      return ''
  }
}

const STATUS_KEYS: Record<ToolStatus, StringKey> = {
  queued: 'tool.statusQueued',
  awaiting: 'tool.statusAwaiting',
  running: 'tool.statusRunning',
  ok: 'tool.statusOk',
  error: 'tool.statusError',
  denied: 'tool.statusDenied',
  interrupted: 'tool.statusInterrupted'
}

export const statusText = (status: ToolStatus, lang: Language = 'zh'): string => t(lang, STATUS_KEYS[status])

export const STATUS_TEXT: Record<ToolStatus, string> = {
  queued: statusText('queued'),
  awaiting: statusText('awaiting'),
  running: statusText('running'),
  ok: statusText('ok'),
  error: statusText('error'),
  denied: statusText('denied'),
  interrupted: statusText('interrupted')
}
