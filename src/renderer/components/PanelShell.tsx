// 右侧面板的通用外壳：标题栏（可带右侧按钮）+ 内容区
import { X } from 'lucide-react'
import type { ReactNode } from 'react'
import { useI18n } from '../i18n'

export function PanelShell({ title, right, onClose, children, className = '', noScroll = false }: {
  title: ReactNode
  /** 标题右边的按钮 */
  right?: ReactNode
  onClose: () => void
  children: ReactNode
  className?: string
  /** 内容自己管滚动（终端、浏览器） */
  noScroll?: boolean
}): React.JSX.Element {
  const { t } = useI18n()
  return (
    <div className={`panel-shell ${className}`}>
      <header className="panel-head">
        <h2 className="panel-title">{title}</h2>
        <div className="panel-head-right">
          {right}
          <button type="button" className="icon-btn icon-btn-xs" title={t('common.closePanelEsc')} aria-label={t('common.closePanel')} data-testid="panel-close" onClick={onClose}>
            <X size={15} />
          </button>
        </div>
      </header>
      <div className={`panel-body ${noScroll ? 'panel-body-noscroll' : ''}`}>{children}</div>
    </div>
  )
}
