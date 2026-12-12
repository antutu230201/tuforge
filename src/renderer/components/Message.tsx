// 聊天记录里的每一种项：用户消息、助手回复（含思考过程）、工具行、计划卡、提示、错误、用量。
import { useState } from 'react'
import {
  Ban, Brain, ChevronDown, ChevronRight, Circle, CircleAlert, CircleCheck, Copy, Info, Loader2, Minus, RotateCcw, XCircle
} from 'lucide-react'
import type { ChatItem, ToolItem, ToolStatus } from '../logic/chat-items'
import { STATUS_TEXT, toolDetail, toolLabel } from '../logic/chat-items'
import { formatMoney, formatTokens } from '../logic/format'
import { PLAN_PREFIX } from '../../shared/title'
import { Markdown } from './Markdown'

const COPY_FEEDBACK_MS = 1500

function CopyButton({ text }: { text: string }): React.JSX.Element {
  const [copied, setCopied] = useState(false)
  return (
    <button
      type="button"
      className="msg-action"
      title="复制"
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true)
          setTimeout(() => setCopied(false), COPY_FEEDBACK_MS)
        })
      }}
    >
      <Copy size={13} />{copied ? '已复制' : '复制'}
    </button>
  )
}

export function UserMessage({ text, image }: { text: string; image?: string }): React.JSX.Element {
  // 计划模式发出去的消息带着一段固定说明：只显示用户自己说的那句，旁边标一下
  const plan = text.startsWith(PLAN_PREFIX)
  return (
    <div className="msg msg-user">
      {image && <img src={image} alt="附件图片" className="msg-image" />}
      {text && (
        <div className="msg-user-text">
          {plan && <><span className="msg-tag">计划模式</span>{'\n'}</>}
          {plan ? text.slice(PLAN_PREFIX.length) : text}
        </div>
      )}
    </div>
  )
}

export function AssistantMessage({ text, reasoning, streaming, isLast, onRetry }: {
  text: string
  reasoning?: string
  streaming?: boolean
  isLast: boolean
  onRetry?: () => void
}): React.JSX.Element {
  return (
    <div className="msg msg-assistant">
      {reasoning && (
        <details className="reasoning" open={streaming && !text}>
          <summary>
            <Brain size={13} />
            <span>{streaming && !text ? '思考中…' : '思考过程'}</span>
            <ChevronDown size={12} className="reasoning-chevron" />
          </summary>
          <div className="reasoning-body">{reasoning}</div>
        </details>
      )}
      {text && (
        <div className="msg-body">
          <Markdown text={text} />
          {streaming && <span className="cursor" aria-hidden="true" />}
        </div>
      )}
      {!streaming && text && (
        <div className="msg-actions">
          <CopyButton text={text} />
          {isLast && onRetry && (
            <button type="button" className="msg-action" title="撤掉这一轮回答，重新生成" onClick={onRetry}>
              <RotateCcw size={13} />重新回答
            </button>
          )}
        </div>
      )}
      {streaming && !text && !reasoning && (
        <div className="msg-thinking"><Loader2 size={14} className="spin" />思考中…</div>
      )}
    </div>
  )
}

const STATUS_ICON: Record<ToolStatus, React.JSX.Element> = {
  queued: <Minus size={13} />,
  awaiting: <span className="tool-dot tool-dot-awaiting" />,
  running: <Loader2 size={13} className="spin" />,
  ok: <CircleCheck size={14} className="tool-icon-ok" />,
  error: <CircleAlert size={14} className="tool-icon-error" />,
  denied: <Ban size={13} className="tool-icon-denied" />,
  interrupted: <XCircle size={14} className="tool-icon-muted" />
}

export function ToolRow({ item }: { item: ToolItem }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const output = item.output ?? ''
  const detail = toolDetail(item.name, item.args)
  const title = `${toolLabel(item.name)}${detail ? `  ${detail}` : ''}`
  return (
    <div className={`tool-row tool-${item.status}`}>
      <button type="button" className="tool-head" onClick={() => setOpen((v) => !v)} aria-expanded={open} title={title}>
        <span className="tool-status">{STATUS_ICON[item.status]}</span>
        <span className="tool-name">{toolLabel(item.name)}</span>
        {detail && <span className="tool-detail">{detail}</span>}
        {item.status !== 'ok' && item.status !== 'running' && (
          <span className={`tool-state ${item.status === 'error' || item.status === 'denied' || item.status === 'interrupted' ? 'tool-state-bad' : ''}`}>
            {STATUS_TEXT[item.status]}
          </span>
        )}
        <ChevronRight size={13} className={`tool-chevron ${open ? 'open' : ''}`} />
      </button>
      {open && (
        <pre className="tool-output">{JSON.stringify(item.args, null, 2)}
{output ? `\n${'─'.repeat(40)}\n${output}` : ''}</pre>
      )}
    </div>
  )
}

export function PlanCard({ steps }: { steps: { title: string; status: 'pending' | 'doing' | 'done' }[] }): React.JSX.Element {
  const done = steps.filter((s) => s.status === 'done').length
  return (
    <div className="plan-card">
      <div className="plan-head">
        <span>任务计划</span>
        <span className="plan-progress">{done}/{steps.length}</span>
      </div>
      <ol className="plan-steps">
        {steps.map((step, i) => (
          <li key={`${i}-${step.title}`} className={`plan-step plan-step-${step.status}`}>
            {step.status === 'done' ? <CircleCheck size={14} /> : step.status === 'doing' ? <Loader2 size={14} className="spin" /> : <Circle size={14} />}
            <span>{step.title}</span>
          </li>
        ))}
      </ol>
    </div>
  )
}

export function NoticeRow({ text }: { text: string }): React.JSX.Element {
  return (
    <div className="notice-row">
      <Info size={13} />
      <span>{text}</span>
    </div>
  )
}

export function ErrorRow({ text, onRetry }: { text: string; onRetry?: () => void }): React.JSX.Element {
  const stopped = text === '任务已停止'
  return (
    <div className={`notice-row ${stopped ? 'notice-row-stopped' : 'notice-row-error'}`}>
      {stopped ? <XCircle size={13} /> : <CircleAlert size={13} />}
      <span>{text}</span>
      {onRetry && !stopped && (
        <button type="button" className="msg-action" onClick={onRetry}>重试</button>
      )}
    </div>
  )
}

export function UsageRow({ usage, amount, currency, discounted, priced, seconds }: {
  usage: { totalTokens: number }
  amount: number
  currency: string
  discounted: boolean
  priced: boolean
  /** 这一轮跑了多少秒；不知道就不显示 */
  seconds?: number
}): React.JSX.Element {
  return (
    <div className="usage-row">
      <span>本次用量 {formatTokens(usage.totalTokens)} tokens</span>
      {seconds !== undefined && <span>· 耗时 {seconds < 60 ? `${Math.round(seconds)} 秒` : `${Math.floor(seconds / 60)} 分 ${Math.round(seconds % 60)} 秒`}</span>}
      <span>· {priced ? `${formatMoney(amount, currency)}${discounted ? '（夜间折扣价）' : ''}` : '未计价（离线演示或没有这个模型的价格）'}</span>
    </div>
  )
}

/** 上下文压缩后，较早的对话被换成了这一条备忘 */
export function SummaryCard({ text }: { text: string }): React.JSX.Element {
  return (
    <details className="summary-card">
      <summary><Info size={13} />之前的对话太长了，已压缩成备忘（点开查看）<ChevronRight size={12} /></summary>
      <Markdown text={text} className="summary-body" />
    </details>
  )
}

/** 状态点：侧栏、顶栏共用 */
export function StatusDot({ status, pulse = false }: { status: 'running' | 'awaiting' | 'blocked' | 'done' | undefined; pulse?: boolean }): React.JSX.Element {
  if (!status) return <span className="status-dot status-none" />
  if (status === 'running') return <Loader2 size={12} className="status-spin" aria-label="运行中" />
  const kind = status === 'awaiting' ? 'awaiting' : status === 'blocked' ? 'blocked' : 'done'
  return <span className={`status-dot status-${kind} ${pulse ? 'pulse' : ''}`} aria-label={status === 'awaiting' ? '待确认' : status === 'blocked' ? '阻塞' : '已完成'} />
}
