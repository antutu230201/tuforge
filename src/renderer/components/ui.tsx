// 通用的小界面元素：对话框、下拉浮层、提示条、键盘提示，以及 Esc 的统一调度。
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { CircleAlert, X } from 'lucide-react'
import { formatKeys } from '../logic/shortcuts'
import { localizeKnownText, useI18n } from '../i18n'

// ───────────── Esc 的调度 ─────────────
// 界面上同时只该有一样东西响应 Esc。弹层打开时把"怎么关掉自己"登记到这里，
// 全局的 Esc 处理（App 里）先问这里：有登记的就关最上层那个，没有才轮到"停止任务"。
const escapeStack: Array<() => void> = []

/** 关掉最上层的弹层。返回是否真的关了东西 */
export function consumeEscape(): boolean {
  const close = escapeStack[escapeStack.length - 1]
  if (!close) return false
  close()
  return true
}

/** 登记一个 Esc 处理。传入 null 表示当前没有弹层要关 */
export function useEscape(handler: (() => void) | null): void {
  const ref = useRef(handler)
  ref.current = handler
  const active = handler !== null
  useEffect(() => {
    if (!active) return
    const entry = (): void => ref.current?.()
    escapeStack.push(entry)
    return () => {
      const index = escapeStack.indexOf(entry)
      if (index >= 0) escapeStack.splice(index, 1)
    }
  }, [active])
}

/** 点击了自己以外的地方、或者窗口失焦时调用 */
export function useDismissable(ref: RefObject<HTMLElement | null>, onDismiss: (() => void) | null): void {
  useEscape(onDismiss)
  useEffect(() => {
    if (!onDismiss) return
    const onPointer = (event: MouseEvent): void => {
      if (ref.current && !ref.current.contains(event.target as Node)) onDismiss()
    }
    // 用 mousedown：否则"点按钮打开菜单"的那次 click 会立刻把菜单关掉
    document.addEventListener('mousedown', onPointer)
    window.addEventListener('blur', onDismiss)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      window.removeEventListener('blur', onDismiss)
    }
  }, [ref, onDismiss])
}

// ───────────── 下拉浮层 ─────────────

export function Popover({
  onClose,
  className = '',
  up = false,
  align = 'left',
  boundaryRef,
  children
}: {
  onClose: () => void
  className?: string
  /** 往上弹（挂在输入框下方的菜单） */
  up?: boolean
  align?: 'left' | 'right'
  /** 把触发按钮也算作"菜单内部"：否则点按钮收起菜单时，紧跟着的 click 又会把它打开 */
  boundaryRef?: RefObject<HTMLElement | null>
  children: ReactNode
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  useDismissable(boundaryRef ?? ref, onClose)
  return (
    <div ref={ref} className={`popover ${up ? 'popover-up' : ''} popover-${align} ${className}`} role="menu">
      {children}
    </div>
  )
}

export function MenuItem({ icon, children, onClick, danger, disabled, hint }: {
  icon?: ReactNode
  children: ReactNode
  onClick: () => void
  danger?: boolean
  disabled?: boolean
  hint?: string
}): React.JSX.Element {
  return (
    <button type="button" role="menuitem" className={`menu-item ${danger ? 'danger' : ''}`} disabled={disabled} onClick={onClick}>
      {icon && <span className="menu-icon">{icon}</span>}
      <span className="menu-text">{children}</span>
      {hint && <span className="menu-hint">{hint}</span>}
    </button>
  )
}

// ───────────── 对话框 ─────────────

export interface ConfirmOptions {
  title: string
  body?: ReactNode
  okLabel?: string
  cancelLabel?: string
  /** 不可撤回的操作：确认按钮用红色 */
  danger?: boolean
}

export function useConfirm(): [(options: ConfirmOptions) => Promise<boolean>, ReactNode] {
  const [current, setCurrent] = useState<(ConfirmOptions & { resolve: (ok: boolean) => void }) | null>(null)
  const confirm = (options: ConfirmOptions): Promise<boolean> =>
    new Promise((resolve) => setCurrent({ ...options, resolve }))
  const close = (result: boolean): void => {
    current?.resolve(result)
    setCurrent(null)
  }
  const dialog = current ? (
    <ConfirmDialog current={current} onClose={close} />
  ) : null
  return [confirm, dialog]
}

function ConfirmDialog({ current, onClose }: {
  current: ConfirmOptions
  onClose: (result: boolean) => void
}): React.JSX.Element {
  const { t } = useI18n()
  return (
    <Dialog title={current.title} onClose={() => onClose(false)} width={440}>
      <DialogBody>
        {current.body && <div className="dialog-text">{current.body}</div>}
        <DialogFooter>
          <button type="button" className="btn" onClick={() => onClose(false)}>{current.cancelLabel ?? t('common.cancel')}</button>
          <button type="button" className={`btn ${current.danger ? 'btn-danger' : 'btn-primary'}`} onClick={() => onClose(true)} data-autofocus>
            {current.okLabel ?? t('common.confirm')}
          </button>
        </DialogFooter>
      </DialogBody>
    </Dialog>
  )
}

export function Dialog({ title, subtitle, onClose, width = 560, children }: {
  title: ReactNode
  subtitle?: ReactNode
  onClose: () => void
  width?: number
  children: ReactNode
}): React.JSX.Element {
  const { t } = useI18n()
  const root = useRef<HTMLDivElement>(null)
  useEscape(onClose)
  useEffect(() => {
    // 打开后把焦点放进对话框：键盘操作落在里面，Enter 不会误触发后面的输入框
    const card = root.current
    const preferred = card?.querySelector<HTMLElement>('[data-autofocus]')
    const first = preferred ?? card?.querySelector<HTMLElement>('input, textarea, select, button:not(.dialog-close)')
    // preventScroll：设置页这类有内层滚动区的对话框，聚焦第一个控件不该把内容顶上去
    first?.focus({ preventScroll: true })
    const onKey = (event: KeyboardEvent): void => {
      // 在单行输入框里按回车 = 点默认按钮（多行输入框、下拉框、链接不拦）
      if (event.key === 'Enter' && !event.isComposing) {
        const target = event.target as HTMLElement
        const tag = target.tagName
        if (tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'A' || tag === 'BUTTON') return
        if (tag === 'INPUT') {
          const ok = card?.querySelector<HTMLElement>('.dialog-footer .btn-primary, .dialog-footer .btn-danger')
          if (ok) {
            event.preventDefault()
            ok.click()
          }
        }
      }
    }
    card?.addEventListener('keydown', onKey)
    return () => card?.removeEventListener('keydown', onKey)
  }, [])
  return createPortal(
    <div className="dialog-mask" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <div ref={root} className="dialog-card" style={{ width }} role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined}>
        <header className="dialog-head">
          <div className="dialog-heading">
            <h2>{title}</h2>
            {subtitle && <div className="dialog-subtitle">{subtitle}</div>}
          </div>
          <button type="button" className="icon-btn dialog-close" onClick={onClose} aria-label={t('common.close')}><X size={16} /></button>
        </header>
        {children}
      </div>
    </div>,
    document.body
  )
}

export const DialogBody = ({ children, className = '' }: { children: ReactNode; className?: string }): React.JSX.Element =>
  <div className={`dialog-body ${className}`}>{children}</div>

export const DialogFooter = ({ children }: { children: ReactNode }): React.JSX.Element =>
  <div className="dialog-footer">{children}</div>

export function Field({ label, hint, children, row }: { label: ReactNode; hint?: ReactNode; children: ReactNode; row?: boolean }): React.JSX.Element {
  return (
    <label className={`field ${row ? 'field-row' : ''}`}>
      <span className="field-label">{label}</span>
      <span className="field-control">{children}</span>
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  )
}

// ───────────── 提示条 ─────────────

export interface ToastItem {
  id: number
  message: string
  level: 'info' | 'success' | 'error'
}

export function ToastViewport({ items, onDismiss }: { items: ToastItem[]; onDismiss: (id: number) => void }): React.JSX.Element {
  const { lang, t } = useI18n()
  return createPortal(
    <div className="toast-viewport" aria-live="polite">
      {items.map((toast) => (
        <div key={toast.id} className={`toast toast-${toast.level}`}>
          {toast.level === 'error' && <CircleAlert size={15} />}
          <span>{localizeKnownText(lang, toast.message)}</span>
          <button type="button" className="toast-close" onClick={() => onDismiss(toast.id)} aria-label={t('common.closeToast')}><X size={13} /></button>
        </div>
      ))}
    </div>,
    document.body
  )
}

let toastSeq = 0
/** 右上角冒一条提示，几秒后自己消失 */
export function useToasts(): { toasts: ToastItem[]; show: (message: string, level?: ToastItem['level']) => void; dismiss: (id: number) => void } {
  const [items, setItems] = useState<ToastItem[]>([])
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>())
  const dismiss = (id: number): void => {
    const timer = timers.current.get(id)
    if (timer) clearTimeout(timer)
    timers.current.delete(id)
    setItems((prev) => prev.filter((t) => t.id !== id))
  }
  const show = (message: string, level: ToastItem['level'] = 'info'): void => {
    const id = ++toastSeq
    setItems((prev) => [...prev.slice(-3), { id, message, level }])
    // 错误多留一会儿，给用户读完的时间
    timers.current.set(id, setTimeout(() => dismiss(id), level === 'error' ? 8000 : 4000))
  }
  useEffect(() => () => { for (const timer of timers.current.values()) clearTimeout(timer) }, [])
  return { toasts: items, show, dismiss }
}

export const Kbd = ({ children }: { children: string }): React.JSX.Element => <kbd className="kbd">{formatKeys(children)}</kbd>

/** 开关 */
export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (next: boolean) => void; label?: string; disabled?: boolean }): React.JSX.Element {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={`switch ${checked ? 'on' : ''}`}
      onClick={() => onChange(!checked)}
    >
      <span className="switch-thumb" />
    </button>
  )
}

/** 一行一段的分隔线，可带标题 */
export const SectionTitle = ({ children, right }: { children: ReactNode; right?: ReactNode }): React.JSX.Element =>
  <div className="section-title"><span>{children}</span>{right}</div>

/** 把焦点挪到某个输入框并放到末尾 */
export function focusEnd(input: HTMLInputElement | HTMLTextAreaElement | null): void {
  if (!input) return
  input.focus()
  const end = input.value.length
  input.setSelectionRange(end, end)
}

export const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))

/** 可拖拽改变宽度的分隔条（面板在右边：往左拖变宽）。返回给分隔条的 onMouseDown */
export function useDragWidth(width: number, setWidth: (next: number) => void, min: number, max: number): (event: ReactMouseEvent) => void {
  const start = useRef({ x: 0, width: 0 })
  return (event: ReactMouseEvent): void => {
    event.preventDefault()
    start.current = { x: event.clientX, width }
    document.body.classList.add('is-resizing')
    const move = (e: MouseEvent): void => setWidth(clamp(start.current.width + (start.current.x - e.clientX), min, max))
    const up = (): void => {
      document.body.classList.remove('is-resizing')
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }
}
