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

const PANEL_BUTTONS: Array<{ panel: Panel; label: string; keys: string; icon: React.JSX.Element }> = [
  { panel: 'files', label: '文件树', keys: 'Ctrl+Shift+E', icon: <FolderTree size={15} /> },
  { panel: 'terminal', label: '终端', keys: 'Ctrl+J', icon: <SquareTerminal size={15} /> },
  { panel: 'browser', label: '内置浏览器', keys: 'Ctrl+T', icon: <AppWindow size={15} /> },
  { panel: 'review', label: 'Review 改动', keys: 'Ctrl+Shift+G', icon: <FileDiff size={15} /> }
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
  const state = thread.state
  const now = useTicker(state?.status === 'running' || state?.status === 'awaiting')
  if (!state) return null
  const seconds = elapsedOf(state.startedAt, state.endedAt, now)
  switch (state.status) {
    case 'running':
      return <span className="status-text status-running" data-testid="thread-status"><Loader2 size={13} className="spin" />运行中 · {formatElapsed(seconds)}</span>
    case 'awaiting':
      return <span className="status-text status-awaiting" data-testid="thread-status"><span className="status-dot status-awaiting pulse" />{state.detail ?? '等你确认'}</span>
    case 'blocked':
      return <span className="status-text status-blocked" data-testid="thread-status"><CircleAlert size={13} />{state.detail ?? '已停止'}</span>
    case 'done':
      return <span className="status-text status-done" data-testid="thread-status"><span className="status-dot status-done" />已完成{seconds >= 1 ? ` · 用时 ${formatElapsed(seconds)}` : ''}</span>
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
  const [editing, setEditing] = useState(false)
  const [menu, setMenu] = useState<'thread' | 'env' | null>(null)
  const wrap = useRef<HTMLDivElement>(null)
  const envWrap = useRef<HTMLDivElement>(null)
  const status = thread.state?.status
  const failed = status === 'blocked' && thread.state?.detail !== '已停止'

  const envLabel = info
    ? info.isolation === 'worktree'
      ? (info.branch ?? '工作树')
      : (info.branch ? `本地 · ${info.branch}` : '本地')
    : (thread.isolation === 'worktree' ? '工作树' : thread.draft ? null : '本地')

  return (
    <header className="topbar">
      <div className="topbar-left">
        <button type="button" className="icon-btn" title={sidebarCollapsed ? '展开侧栏（Ctrl+B）' : '收起侧栏（Ctrl+B）'} aria-label="切换侧栏" data-testid="toggle-sidebar"
          onClick={onToggleSidebar}>
          <PanelLeft size={16} />
        </button>
        {editing ? (
          <input
            className="title-input"
            data-testid="title-input"
            defaultValue={thread.title}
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
          <button type="button" className="topbar-title" data-testid="thread-title" title="点击重命名" onClick={() => setEditing(true)}>
            {thread.title}
          </button>
        )}
      </div>
      <div className="topbar-center">
        <ThreadStatusView thread={thread} />
        {thread.state?.status === 'awaiting' && <span className="topbar-hint">按 Enter 允许、Esc 拒绝</span>}
        {failed && (
          <button type="button" className="btn btn-ghost" data-testid="retry-btn" onClick={onRetry}><RotateCcw size={13} />重试</button>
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
                    独立工作树，分支 {info.branch}。改动不会影响主项目目录，审完再合并回去。
                  </div>
                )}
                <MenuItem icon={<Folder size={14} />} onClick={() => { setMenu(null); onReveal(info?.workspace ?? thread.workspace ?? '') }}>
                  在文件管理器中打开{info?.isolation === 'worktree' ? '工作树' : '项目目录'}
                </MenuItem>
                {info?.isolation === 'worktree' && (
                  <MenuItem icon={<Folder size={14} />} onClick={() => { setMenu(null); onReveal(info.root) }}>
                    打开主项目目录
                    <span className="menu-hint">{basename(info.root)}</span>
                  </MenuItem>
                )}
                <MenuItem icon={<FileDiff size={14} />} onClick={() => { setMenu(null); onTogglePanel('review') }} hint="Ctrl+Shift+G">
                  查看这个任务改了什么
                </MenuItem>
              </Popover>
            )}
          </div>
        )}
        <div className="topbar-panels">
          {PANEL_BUTTONS.map((item) => (
            <button key={item.panel} type="button" className={`icon-btn ${panel === item.panel ? 'icon-btn-on' : ''}`} title={`${item.label}（${item.keys}）`}
              aria-label={item.label} data-testid={`panel-${item.panel}`} aria-pressed={panel === item.panel} onClick={() => onTogglePanel(item.panel)}>
              {item.icon}
            </button>
          ))}
        </div>
        <div className="thread-menu-wrap" ref={wrap}>
          <button type="button" className="icon-btn" title="更多" aria-label="更多操作" aria-haspopup="menu" aria-expanded={menu === 'thread'} data-testid="thread-menu"
            onClick={() => setMenu(menu === 'thread' ? null : 'thread')}>
            <MoreHorizontal size={16} />
          </button>
          {menu === 'thread' && (
            <Popover onClose={() => setMenu(null)} boundaryRef={wrap} align="right" className="thread-menu">
              <MenuItem icon={<Pencil size={14} />} onClick={() => { setMenu(null); setEditing(true) }}>重命名</MenuItem>
              <MenuItem icon={<Download size={14} />} onClick={() => { setMenu(null); onExport() }}>导出对话为 Markdown</MenuItem>
              <MenuItem icon={<RotateCcw size={14} />} onClick={() => { setMenu(null); onRestoreCheckpoint() }}>把文件回滚到最近一次检查点</MenuItem>
              <MenuItem icon={<Trash2 size={14} />} danger onClick={() => { setMenu(null); onRemove() }}>删除这个任务</MenuItem>
            </Popover>
          )}
        </div>
      </div>
    </header>
  )
}
