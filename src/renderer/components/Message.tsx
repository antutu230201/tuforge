// 聊天记录里的每一种项：用户消息、助手回复（含思考过程）、工具行、计划卡、提示、错误、用量。
import { useState } from 'react'
import {
  Ban, Brain, ChevronDown, ChevronRight, Circle, CircleAlert, CircleCheck, Copy, Info, Loader2, Minus, RotateCcw, XCircle
} from 'lucide-react'
import type { ChatItem, ToolItem, ToolStatus } from '../logic/chat-items'
import { statusText, toolDetail, toolLabel } from '../logic/chat-items'
import { localizeKnownText, useI18n, type StringKey, type TParams } from '../i18n'
import { formatMoney, formatTokens } from '../logic/format'
import { PLAN_PREFIX } from '../../shared/title'
import { Markdown } from './Markdown'

const COPY_FEEDBACK_MS = 1500

function CopyButton({ text }: { text: string }): React.JSX.Element {
  const { t } = useI18n()
  const [copied, setCopied] = useState(false)
  return (
    <button
      type="button"
      className="msg-action"
      title={t('common.copy')}
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true)
          setTimeout(() => setCopied(false), COPY_FEEDBACK_MS)
        })
      }}
    >
      <Copy size={13} />{copied ? t('common.copied') : t('common.copy')}
    </button>
  )
}

export function UserMessage({ text, image }: { text: string; image?: string }): React.JSX.Element {
  const { t } = useI18n()
  // 计划模式发出去的消息带着一段固定说明：只显示用户自己说的那句，旁边标一下
  const plan = text.startsWith(PLAN_PREFIX)
  return (
    <div className="msg msg-user">
      {image && <img src={image} alt={t('chat.attachmentImage')} className="msg-image" />}
      {text && (
        <div className="msg-user-text">
          {plan && <><span className="msg-tag">{t('chat.planModeTag')}</span>{'\n'}</>}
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
  const { t } = useI18n()
  return (
    <div className="msg msg-assistant">
      {reasoning && (
        <details className="reasoning" open={streaming && !text}>
          <summary>
            <Brain size={13} />
            <span>{streaming && !text ? t('chat.thinking') : t('chat.reasoning')}</span>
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
            <button type="button" className="msg-action" title={t('chat.retryTitle')} onClick={onRetry}>
              <RotateCcw size={13} />{t('chat.regenerate')}
            </button>
          )}
        </div>
      )}
      {streaming && !text && !reasoning && (
        <div className="msg-thinking"><Loader2 size={14} className="spin" />{t('chat.thinking')}</div>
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
  const { lang } = useI18n()
  const [open, setOpen] = useState(false)
  const output = item.output ?? ''
  const detail = toolDetail(item.name, item.args, lang)
  const title = `${toolLabel(item.name, lang)}${detail ? `  ${detail}` : ''}`
  return (
    <div className={`tool-row tool-${item.status}`}>
      <button type="button" className="tool-head" onClick={() => setOpen((v) => !v)} aria-expanded={open} title={title}>
        <span className="tool-status">{STATUS_ICON[item.status]}</span>
        <span className="tool-name">{toolLabel(item.name, lang)}</span>
        {detail && <span className="tool-detail">{detail}</span>}
        {item.status !== 'ok' && item.status !== 'running' && (
          <span className={`tool-state ${item.status === 'error' || item.status === 'denied' || item.status === 'interrupted' ? 'tool-state-bad' : ''}`}>
            {statusText(item.status, lang)}
          </span>
        )}
        <ChevronRight size={13} className={`tool-chevron ${open ? 'open' : ''}`} />
      </button>
      {open && (
        <pre className="tool-output">{JSON.stringify(item.args, null, 2)}
{output ? `\n${'─'.repeat(40)}\n${localizeKnownText(lang, output)}` : ''}</pre>
      )}
    </div>
  )
}

export function PlanCard({ steps }: { steps: { title: string; status: 'pending' | 'doing' | 'done' }[] }): React.JSX.Element {
  const { t } = useI18n()
  const done = steps.filter((s) => s.status === 'done').length
  return (
    <div className="plan-card">
      <div className="plan-head">
        <span>{t('chat.planTitle')}</span>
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

export function NoticeRow({ text, messageKey, messageParams }: { text: string; messageKey?: StringKey; messageParams?: TParams }): React.JSX.Element {
  const { lang, t } = useI18n()
  return (
    <div className="notice-row">
      <Info size={13} />
      <span>{messageKey ? t(messageKey, messageParams) : localizeKnownText(lang, text)}</span>
    </div>
  )
}

export function ErrorRow({ text, onRetry }: { text: string; onRetry?: () => void }): React.JSX.Element {
  const { lang, t } = useI18n()
  const stopped = text === '任务已停止'
  return (
    <div className={`notice-row ${stopped ? 'notice-row-stopped' : 'notice-row-error'}`}>
      {stopped ? <XCircle size={13} /> : <CircleAlert size={13} />}
      <span>{localizeKnownText(lang, text)}</span>
      {onRetry && !stopped && (
        <button type="button" className="msg-action" onClick={onRetry}>{t('common.retry')}</button>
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
  const { lang, t } = useI18n()
  return (
    <div className="usage-row">
      <span>{t('chat.usage', { tokens: formatTokens(usage.totalTokens, lang) })}</span>
      {seconds !== undefined && <span>{seconds < 60
        ? t('chat.usageSeconds', { seconds: Math.round(seconds) })
        : t('chat.usageMinutes', { minutes: Math.floor(seconds / 60), seconds: Math.round(seconds % 60) })}</span>}
      <span>· {priced ? `${formatMoney(amount, currency)}${discounted ? t('chat.nightPrice') : ''}` : t('chat.unpriced')}</span>
    </div>
  )
}

/** 上下文压缩后，较早的对话被换成了这一条备忘 */
export function SummaryCard({ text }: { text: string }): React.JSX.Element {
  const { t } = useI18n()
  return (
    <details className="summary-card">
      <summary><Info size={13} />{t('chat.summaryTitle')}<ChevronRight size={12} /></summary>
      <Markdown text={text} className="summary-body" />
    </details>
  )
}

/** 状态点：侧栏、顶栏共用 */
export function StatusDot({ status, pulse = false }: { status: 'running' | 'awaiting' | 'blocked' | 'done' | undefined; pulse?: boolean }): React.JSX.Element {
  const { t } = useI18n()
  if (!status) return <span className="status-dot status-none" />
  if (status === 'running') return <Loader2 size={12} className="status-spin" aria-label={t('common.running')} />
  const kind = status === 'awaiting' ? 'awaiting' : status === 'blocked' ? 'blocked' : 'done'
  return <span className={`status-dot status-${kind} ${pulse ? 'pulse' : ''}`} aria-label={status === 'awaiting' ? t('chat.statusAwaiting') : status === 'blocked' ? t('chat.statusBlocked') : t('common.done')} />
}

/** 上下文压缩可视化：前后 token 条、保留了什么，摘要可展开 */
export function CompactCard({ item }: { item: Extract<ChatItem, { kind: 'compact' }> }): React.JSX.Element {
  const { lang, t } = useI18n()
  const ratio = item.before > 0 ? Math.min(100, Math.round((item.after / item.before) * 100)) : 100
  const note = item.summarized > 0
    ? t('chat.compactSummaryNote', { count: item.summarized })
    : item.truncated > 0 ? t('chat.compactTruncateNote', { count: item.truncated }) : ''
  return (
    <div className="compact-card" data-testid="compact-card">
      <div className="compact-head"><Info size={13} /><b>{t('chat.compactTitle')}</b></div>
      <div className="compact-bar" role="img" aria-label={`${item.before} → ${item.after}`}>
        <span className="compact-bar-fill" style={{ width: `${ratio}%` }} />
      </div>
      <p>{t('chat.compactDetail', { before: formatTokens(item.before, lang), after: formatTokens(item.after, lang), kept: item.kept, summaryNote: note })}</p>
      {item.summary && (
        <details className="compact-summary">
          <summary>{t('chat.compactViewSummary')}<ChevronRight size={12} /></summary>
          <Markdown text={item.summary} className="summary-body" />
        </details>
      )}
    </div>
  )
}
