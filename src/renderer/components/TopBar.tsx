// 顶栏：线程标题、状态与计时、工作环境徽标、右侧面板的开关、线程菜单
import { useEffect, useRef, useState } from 'react'
import {
  AppWindow, CircleAlert, Download, FileDiff, Folder, FolderTree, GitBranch, Loader2, MoreHorizontal, PanelLeft, Pencil,
  RotateCcw, SquareTerminal, Trash2
} from 'lucide-react'
import type { WorkspaceInfo } from '../../shared/types'
import type { ThreadData } from '../logic/threads'
import { basename, elapsedOf, formatElapsed, shortenPath } from '../logic/format'
import { MenuItem, Popover } from './ui'
import type { Panel } from './panel'
import { localizeKnownText, useI18n, type StringKey } from '../i18n'

const PANEL_BUTTONS: Array<{ panel: Panel; labelKey: StringKey; keys: string; icon: React.JSX.Element }> = [
  { panel: 'files', labelKey: 'topbar.files', keys: 'Ctrl+Shift+E', icon: <FolderTree size={15} /> },
  { panel: 'terminal', labelKey: 'topbar.terminal', keys: 'Ctrl+J', icon: <SquareTerminal size={15} /> },
  { panel: 'browser', labelKey: 'topbar.browser', keys: 'Ctrl+T', icon: <AppWindow size={15} /> },
  { panel: 'review', labelKey: 'topbar.review', keys: 'Ctrl+Shift+G', icon: <FileDiff size={15} /> }
]

/** 运行中每半秒刷新一次计时；没在跑就不走表 */
function useTicker(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(timer)
  }, [active])
  return now
}

export function ThreadStatusView({ thread }: { thread: ThreadData }): React.JSX.Element | null {
  const { lang, t } = useI18n()
  const state = thread.state
  const now = useTicker(state?.status === 'running' || state?.status === 'awaiting')
  if (!state) return null
  const seconds = elapsedOf(state.startedAt, state.endedAt, now)
  switch (state.status) {
    case 'running':
      return <span className="status-text status-running" data-testid="thread-status"><Loader2 size={13} className="spin" />{t('topbar.runningElapsed', { elapsed: formatElapsed(seconds) })}</span>
    case 'awaiting':
      return <span className="status-text status-awaiting" data-testid="thread-status"><span className="status-dot status-awaiting pulse" />{state.detail ? localizeKnownText(lang, state.detail) : t('topbar.awaiting')}</span>
    case 'blocked':
      return <span className="status-text status-blocked" data-testid="thread-status"><CircleAlert size={13} />{state.detail ? localizeKnownText(lang, state.detail) : t('topbar.stopped')}</span>
    case 'done':
      return <span className="status-text status-done" data-testid="thread-status"><span className="status-dot status-done" />{seconds >= 1 ? t('topbar.doneElapsed', { elapsed: formatElapsed(seconds) }) : t('common.done')}</span>
  }
}

export function TopBar({ thread, info, sidebarCollapsed, onToggleSidebar, panel, onTogglePanel, onRename, onExport, onRestoreCheckpoint, onRemove, onRetry, onReveal }: {
  thread: ThreadData
  /** 当前线程工作目录的 Git 信息；还没查到时为 null */
  info: WorkspaceInfo | null
  sidebarCollapsed: boolean
  onToggleSidebar: () => void
  panel: Panel | null
  onTogglePanel: (panel: Panel) => void
  onRename: (title: string) => void
  onExport: () => void
  onRestoreCheckpoint: () => void
  onRemove: () => void
  onRetry: () => void
  onReveal: (path: string) => void
}): React.JSX.Element {
  const { t } = useI18n()
  const [editing, setEditing] = useState(false)
  const [menu, setMenu] = useState<'thread' | 'env' | null>(null)
  const wrap = useRef<HTMLDivElement>(null)
  const envWrap = useRef<HTMLDivElement>(null)
  const status = thread.state?.status
  const failed = status === 'blocked' && thread.state?.detail !== '已停止'

  const envLabel = info
    ? info.isolation === 'worktree'
      ? (info.branch ?? t('common.worktree'))
      : (info.branch ? t('topbar.localBranch', { branch: info.branch }) : t('common.local'))
    : (thread.isolation === 'worktree' ? t('common.worktree') : thread.draft ? null : t('common.local'))

  return (
    <header className="topbar">
      <div className="topbar-left">
        <button type="button" className="icon-btn" title={sidebarCollapsed ? t('topbar.expandSidebarKeys') : t('topbar.collapseSidebarKeys')} aria-label={t('topbar.toggleSidebar')} data-testid="toggle-sidebar"
          onClick={onToggleSidebar}>
          <PanelLeft size={16} />
        </button>
        {editing ? (
          <input
            className="title-input"
            data-testid="title-input"
            defaultValue={thread.draft && thread.title === '新任务' ? t('sidebar.newTask') : thread.title}
            autoFocus
            onFocus={(event) => event.currentTarget.select()}
            onBlur={(event) => { setEditing(false); onRename(event.currentTarget.value) }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return
              if (event.key === 'Enter') event.currentTarget.blur()
              if (event.key === 'Escape') { event.stopPropagation(); setEditing(false) }
            }}
          />
        ) : (
          <button type="button" className="topbar-title" data-testid="thread-title" title={t('topbar.clickRename')} onClick={() => setEditing(true)}>
            {thread.draft && thread.title === '新任务' ? t('sidebar.newTask') : thread.title}
          </button>
        )}
      </div>
      <div className="topbar-center">
        <ThreadStatusView thread={thread} />
        {thread.state?.status === 'awaiting' && <span className="topbar-hint">{t('topbar.approvalHint')}</span>}
        {failed && (
          <button type="button" className="btn btn-ghost" data-testid="retry-btn" onClick={onRetry}><RotateCcw size={13} />{t('common.retry')}</button>
        )}
      </div>
      <div className="topbar-right">
        {envLabel && (
          <div className="env-wrap" ref={envWrap}>
            <button type="button" className={`chip ${thread.isolation === 'worktree' ? 'chip-worktree' : ''}`} data-testid="env-chip"
              title={info?.workspace ?? thread.workspace ?? ''} onClick={() => setMenu(menu === 'env' ? null : 'env')}>
              {thread.isolation === 'worktree' ? <GitBranch size={13} /> : <Folder size={13} />}
              <span className="chip-text">{envLabel}</span>
            </button>
            {menu === 'env' && (
              <Popover onClose={() => setMenu(null)} boundaryRef={envWrap} className="env-menu">
                <div className="menu-path">{shortenPath(info?.workspace ?? thread.workspace ?? '', 64)}</div>
                {info?.isolation === 'worktree' && (
                  <div className="menu-note">
                    {t('topbar.worktreeNote', { branch: info.branch ?? '' })}
                  </div>
                )}
                <MenuItem icon={<Folder size={14} />} onClick={() => { setMenu(null); onReveal(info?.workspace ?? thread.workspace ?? '') }}>
                  {info?.isolation === 'worktree' ? t('topbar.openWorktreeInExplorer') : t('topbar.openProjectInExplorer')}
                </MenuItem>
                {info?.isolation === 'worktree' && (
                  <MenuItem icon={<Folder size={14} />} onClick={() => { setMenu(null); onReveal(info.root) }}>
                    {t('topbar.openMainProject')}
                    <span className="menu-hint">{basename(info.root)}</span>
                  </MenuItem>
                )}
                <MenuItem icon={<FileDiff size={14} />} onClick={() => { setMenu(null); onTogglePanel('review') }} hint="Ctrl+Shift+G">
                  {t('topbar.viewChanges')}
                </MenuItem>
              </Popover>
            )}
          </div>
        )}
        <div className="topbar-panels">
          {PANEL_BUTTONS.map((item) => (
            <button key={item.panel} type="button" className={`icon-btn ${panel === item.panel ? 'icon-btn-on' : ''}`} title={t('topbar.panelKeys', { label: t(item.labelKey), keys: item.keys })}
              aria-label={t(item.labelKey)} data-testid={`panel-${item.panel}`} aria-pressed={panel === item.panel} onClick={() => onTogglePanel(item.panel)}>
              {item.icon}
            </button>
          ))}
        </div>
        <div className="thread-menu-wrap" ref={wrap}>
          <button type="button" className="icon-btn" title={t('topbar.more')} aria-label={t('topbar.moreActions')} aria-haspopup="menu" aria-expanded={menu === 'thread'} data-testid="thread-menu"
            onClick={() => setMenu(menu === 'thread' ? null : 'thread')}>
            <MoreHorizontal size={16} />
          </button>
          {menu === 'thread' && (
            <Popover onClose={() => setMenu(null)} boundaryRef={wrap} align="right" className="thread-menu">
              <MenuItem icon={<Pencil size={14} />} onClick={() => { setMenu(null); setEditing(true) }}>{t('common.rename')}</MenuItem>
              <MenuItem icon={<Download size={14} />} onClick={() => { setMenu(null); onExport() }}>{t('topbar.exportMarkdown')}</MenuItem>
              <MenuItem icon={<RotateCcw size={14} />} onClick={() => { setMenu(null); onRestoreCheckpoint() }}>{t('topbar.rollbackCheckpoint')}</MenuItem>
              <MenuItem icon={<Trash2 size={14} />} danger onClick={() => { setMenu(null); onRemove() }}>{t('topbar.deleteTask')}</MenuItem>
            </Popover>
          )}
        </div>
      </div>
    </header>
  )
}
