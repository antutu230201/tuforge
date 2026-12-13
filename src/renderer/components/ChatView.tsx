// 聊天记录区域：把一个线程的聊天项画出来，处理滚动，底部挂审批卡。
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown, ShieldAlert } from 'lucide-react'
import type { Approval } from '../logic/threads'
import type { ChatItem } from '../logic/chat-items'
import { AssistantMessage, CompactCard, ErrorRow, NoticeRow, PlanCard, SummaryCard, ToolRow, UsageRow, UserMessage } from './Message'
import { Kbd } from './ui'
import { useI18n, type StringKey } from '../i18n'

const SUGGESTION_KEYS: StringKey[] = ['chat.suggestion1', 'chat.suggestion2', 'chat.suggestion3', 'chat.suggestion4']
/** 距底超过这么多像素，就认为用户翻上去看了，不再自动跟着滚 */
const STICK_DISTANCE = 120

export function ChatView({ items, empty, onRetry, children }: {
  items: ChatItem[]
  /** 空线程时显示什么 */
  empty: React.JSX.Element
  onRetry?: () => void
  /** 挂在最下面的东西（审批卡、排队提示） */
  children?: React.ReactNode
}): React.JSX.Element {
  const { t } = useI18n()
  const scrollRef = useRef<HTMLDivElement>(null)
  const [away, setAway] = useState(false)
  // 内容变长后贴着底部：用 layoutEffect，避免先画在旧位置再跳一下
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (el && !away) el.scrollTop = el.scrollHeight
  })
  const onScroll = (): void => {
    const el = scrollRef.current
    if (el) setAway(el.scrollHeight - el.scrollTop - el.clientHeight > STICK_DISTANCE)
  }
  const lastAssistant = (() => {
    for (let i = items.length - 1; i >= 0; i--) if (items[i].kind === 'assistant') return items[i].id
    return null
  })()

  if (!items.length) {
    return (
      <div className="chat-scroll" ref={scrollRef} onScroll={onScroll}>
        {empty}
        {children}
      </div>
    )
  }

  return (
    <div className="chat-scroll" ref={scrollRef} onScroll={onScroll}>
      <div className="chat-list">
        {items.map((item) => {
          switch (item.kind) {
            case 'user':
              return <UserMessage key={item.id} text={item.text} image={item.image} />
            case 'assistant':
              return (
                <AssistantMessage
                  key={item.id}
                  text={item.text}
                  reasoning={item.reasoning}
                  streaming={item.streaming}
                  isLast={item.id === lastAssistant}
                  onRetry={onRetry}
                />
              )
            case 'tool':
              return <ToolRow key={item.id} item={item} />
            case 'plan':
              return <PlanCard key={item.id} steps={item.steps} />
            case 'notice':
              return <NoticeRow key={item.id} text={item.text} messageKey={item.messageKey} messageParams={item.messageParams} />
            case 'error':
              return <ErrorRow key={item.id} text={item.text} onRetry={onRetry} />
            case 'usage':
              return <UsageRow key={item.id} usage={item.usage} amount={item.cost.amount} currency={item.cost.currency}
                discounted={item.cost.discounted} priced={item.cost.priced} seconds={item.seconds} />
            case 'summary':
              return <SummaryCard key={item.id} text={item.text} />
            case 'compact':
              return <CompactCard key={item.id} item={item} />
          }
        })}
        {children}
      </div>
      {away && (
        <button type="button" className="jump-bottom" onClick={() => { scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' }); setAway(false) }}>
          <ArrowDown size={14} />{t('chat.backToBottom')}
        </button>
      )}
    </div>
  )
}

export function EmptyState({ suggestions, onPick, hasWorkspace }: { suggestions?: string[]; onPick: (text: string) => void; hasWorkspace: boolean }): React.JSX.Element {
  const { t } = useI18n()
  return (
    <div className="empty">
      <div className="empty-mark">T</div>
      <h1>{t('chat.emptyTitle')}</h1>
      <p>{hasWorkspace ? t('chat.emptyWithWorkspace') : t('chat.emptyNoWorkspace')}</p>
      <div className="chips">
        {(suggestions ?? SUGGESTION_KEYS.map((key) => t(key))).map((text) => (
          <button key={text} type="button" className="chip" onClick={() => onPick(text)}>{text}</button>
        ))}
      </div>
    </div>
  )
}

/** 审批卡：agent 要执行一个需要你同意的操作 */
export function ApprovalCard({ approval, onRespond }: { approval: Approval; onRespond: (ok: boolean) => void }): React.JSX.Element {
  const { t } = useI18n()
  const allowRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    // 焦点在输入框里时不要抢：用户可能正在打字。别处的话把焦点放到"允许"上，回车就能批
    const active = document.activeElement
    if (!(active instanceof HTMLTextAreaElement) && !(active instanceof HTMLInputElement)) allowRef.current?.focus()
  }, [approval.id])
  const { name, args } = approval
  return (
    <div className="approval" role="alertdialog" aria-label={t('chat.approvalLabel')}>
      <div className="approval-title">
        <ShieldAlert size={15} />
        <span>{t('chat.approvalRequest')} <b>{name}</b></span>
      </div>
      <ApprovalDetail name={name} args={args} />
      <div className="approval-actions">
        <button ref={allowRef} type="button" className="btn btn-primary" onClick={() => onRespond(true)}>{t('chat.allow')}<Kbd>Enter</Kbd></button>
        <button type="button" className="btn" onClick={() => onRespond(false)}>{t('chat.reject')}<Kbd>Esc</Kbd></button>
      </div>
    </div>
  )
}

function ApprovalDetail({ name, args }: { name: string; args: Record<string, unknown> }): React.JSX.Element {
  const { t } = useI18n()
  const text = (value: unknown): string => (typeof value === 'string' ? value : JSON.stringify(value, null, 2))
  if (name === 'edit_file') {
    return (
      <div className="approval-diff">
        <div className="approval-file">{text(args.path)}</div>
        {text(args.old_text ?? '').split('\n').map((line, i) => <div key={`o${i}`} className="diff-line diff-del"><span className="diff-sign">-</span><span className="diff-text">{line || ' '}</span></div>)}
        {text(args.new_text ?? '').split('\n').map((line, i) => <div key={`n${i}`} className="diff-line diff-add"><span className="diff-sign">+</span><span className="diff-text">{line || ' '}</span></div>)}
      </div>
    )
  }
  if (name === 'write_file') {
    const content = text(args.content ?? '')
    const lines = content.split('\n')
    return (
      <div className="approval-diff">
        <div className="approval-file">{text(args.path)}<span className="approval-muted">{t('chat.newFileLines', { count: lines.length })}</span></div>
        {lines.slice(0, 12).map((line, i) => <div key={i} className="diff-line diff-add"><span className="diff-sign">+</span><span className="diff-text">{line || ' '}</span></div>)}
        {lines.length > 12 && <div className="approval-more">{t('chat.moreLines', { count: lines.length - 12 })}</div>}
      </div>
    )
  }
  if (name === 'run_command') {
    return <pre className="approval-cmd">{text(args.command)}</pre>
  }
  return <pre className="approval-args">{JSON.stringify(args, null, 2).slice(0, 1200)}</pre>
}
