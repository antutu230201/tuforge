// 侧栏：项目切换、新任务、搜索、定时任务入口、任务列表（带状态点，按时间分组）。
import { useMemo, useRef, useState } from 'react'
import {
  ChevronRight, Copy, Folder, Moon, Pencil, Pin, PinOff, Plus, Search, Settings, Sun, Trash2, Wallet, X, CalendarClock
} from 'lucide-react'
import { matchesStatus, statusCounts, type StatusFilter, type ThreadData } from '../logic/threads'
import { StatusDot } from './Message'
import { basename, formatMoney } from '../logic/format'
import { Popover } from './ui'
import { useI18n, type StringKey } from '../i18n'

const DAY = 86_400_000

/** 今天 / 昨天 / 最近 7 天 / 更早（返回语言包的键，显示时再翻译） */
function groupOf(updatedAt: number, now: number): StringKey {
  const startOfToday = new Date(now)
  startOfToday.setHours(0, 0, 0, 0)
  const diff = startOfToday.getTime() - new Date(updatedAt).setHours(0, 0, 0, 0)
  if (diff <= 0) return 'sidebar.groupToday'
  if (diff === DAY) return 'sidebar.groupYesterday'
  if (diff < 7 * DAY) return 'sidebar.groupWeek'
  return 'sidebar.groupOlder'
}
const GROUP_ORDER: StringKey[] = ['sidebar.groupToday', 'sidebar.groupYesterday', 'sidebar.groupWeek', 'sidebar.groupOlder']

export function Sidebar({ threads, activeId, collapsed, query, onQuery, workspace, onPickWorkspace, onSwitchWorkspace, automationCount, runningCount,
  onOpenAutomations, costToday, costLoaded, onOpenCost, onOpenSettings, theme, onToggleTheme, onSelect, onNew, onTogglePin, onRename, onRemove, onFork, onToggleCollapsed
}: {
  threads: ThreadData[]
  activeId: string
  collapsed: boolean
  query: string
  onQuery: (value: string) => void
  /** 当前设置里的项目目录；没选就是空串 */
  workspace: string
  onPickWorkspace: () => void
  onSwitchWorkspace: (dir: string) => void
  /** 启用中的定时任务数 */
  automationCount: number
  /** 正在跑的任务数（含等审批） */
  runningCount: number
  onOpenAutomations: () => void
  /** 今天的花费（人民币）；没数据时为 null */
  costToday: number | null
  costLoaded: boolean
  onOpenCost: () => void
  onOpenSettings: () => void
  theme: string
  onToggleTheme: () => void
  onSelect: (sessionId: string) => void
  onNew: () => void
  onTogglePin: (sessionId: string) => void
  onRename: (sessionId: string, title: string) => void
  onRemove: (sessionId: string) => void
  onFork: (sessionId: string) => void
  onToggleCollapsed: () => void
}): React.JSX.Element {
  const { t } = useI18n()
  const recent = useMemo(() => {
    try {
      const list = JSON.parse(localStorage.getItem('tuforge-workspaces') ?? '[]') as string[]
      return list.filter((w) => typeof w === 'string' && w !== workspace).slice(0, 6)
    } catch {
      return []
    }
  }, [workspace])

  const [picking, setPicking] = useState(false)
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const pickerWrap = useRef<HTMLDivElement>(null)

  if (collapsed) {
    return (
      <nav className="sidebar sidebar-collapsed" aria-label={t('sidebar.label')}>
        <button type="button" className="icon-btn" title={t('sidebar.expandKeys')} aria-label={t('sidebar.expand')} onClick={onToggleCollapsed}><ChevronRight size={16} /></button>
        <button type="button" className="icon-btn" title={t('sidebar.newTaskKeys')} aria-label={t('sidebar.newTask')} onClick={onNew}><Plus size={16} /></button>
        {runningCount > 0 && <span className="rail-dot" title={t('sidebar.runningCount', { count: runningCount })} />}
        <button type="button" className="icon-btn" title={t('common.automations')} aria-label={t('common.automations')} onClick={onOpenAutomations}><CalendarClock size={16} /></button>
        <button type="button" className="icon-btn sidebar-end" title={t('sidebar.settingsKeys')} aria-label={t('common.settings')} onClick={onOpenSettings}><Settings size={16} /></button>
      </nav>
    )
  }

  const counts = statusCounts(threads)
  const keyword = query.trim().toLowerCase()
  const visible = threads.filter((t) => matchesStatus(t, statusFilter) && (!keyword || t.title.toLowerCase().includes(keyword)))
  const pinned = visible.filter((t) => t.pinned)
  const rest = visible.filter((t) => !t.pinned)
  const now = Date.now()
  const groups = GROUP_ORDER.map((name) => ({ name, items: rest.filter((thread) => groupOf(thread.updatedAt, now) === name) })).filter((g) => g.items.length)
  const folder = workspace ? basename(workspace) : ''

  return (
    <nav className="sidebar" aria-label={t('sidebar.label')}>
      <div className="sidebar-top">
        <div className="workspace-switch" ref={pickerWrap}>
          <button type="button" className="workspace-btn" data-testid="workspace-switch" title={workspace || t('sidebar.pickFolderKeys')}
            aria-haspopup="menu" aria-expanded={picking} onClick={() => setPicking((v) => !v)}>
            <span className="logo-mark">T</span>
            <span className="workspace-name">{folder || t('sidebar.pickFolder')}</span>
            <ChevronRight size={13} className={`workspace-chevron ${picking ? 'open' : ''}`} />
          </button>
          {picking && (
            <Popover onClose={() => setPicking(false)} boundaryRef={pickerWrap} className="workspace-menu">
              <div className="menu-heading">{t('sidebar.project')}</div>
              {workspace && (
                <button type="button" role="menuitem" className="menu-item menu-item-selected" onClick={() => setPicking(false)}>
                  <span className="menu-icon menu-check"><Folder size={13} /></span>
                  <span className="menu-text">{folder}</span>
                </button>
              )}
              {recent.map((dir) => (
                <button key={dir} type="button" role="menuitem" className="menu-item" title={dir} onClick={() => { setPicking(false); onSwitchWorkspace(dir) }}>
                  <span className="menu-icon" />
                  <span className="menu-text">{basename(dir)}</span>
                </button>
              ))}
              <button type="button" role="menuitem" className="menu-item" onClick={() => { setPicking(false); onPickWorkspace() }}>
                <span className="menu-icon"><Plus size={13} /></span>
                <span className="menu-text">{t('sidebar.openOtherFolder')}</span>
                <span className="menu-hint">Ctrl+O</span>
              </button>
            </Popover>
          )}
        </div>
        <button type="button" className="sidebar-action" data-testid="new-thread" onClick={onNew}>
          <Plus size={15} /><span>{t('sidebar.newTask')}</span><kbd className="kbd sidebar-kbd">Ctrl+N</kbd>
        </button>
        <button type="button" className="sidebar-action" data-testid="open-automations" onClick={onOpenAutomations}>
          <CalendarClock size={15} /><span>{t('common.automations')}</span>
          {automationCount > 0 && <span className="count-badge" data-testid="automation-count">{automationCount}</span>}
        </button>
        <div className="status-summary" data-testid="status-summary" role="group" aria-label={t('status.all')}>
          {(['all', 'running', 'awaiting', 'done', 'blocked'] as StatusFilter[]).map((filter) => (
            <button key={filter} type="button" data-testid={`status-filter-${filter}`}
              className={`status-chip ${statusFilter === filter ? 'status-chip-on' : ''}`}
              aria-pressed={statusFilter === filter}
              onClick={() => setStatusFilter(filter)}>
              {t(`status.${filter}`)} {counts[filter]}
            </button>
          ))}
        </div>
        <label className="search-box">
          <Search size={14} />
          <input value={query} placeholder={t('sidebar.searchTasks')} aria-label={t('sidebar.searchTasks')} onChange={(event) => onQuery(event.target.value)} />
          {query && <button type="button" className="icon-btn icon-btn-xs" aria-label={t('sidebar.clearSearch')} onClick={() => onQuery('')}><X size={12} /></button>}
        </label>
      </div>

      <div className="thread-list" role="list">
        {threads.length === 0 && <div className="thread-empty">{keyword ? t('sidebar.noMatching') : t('sidebar.noTasks')}</div>}
        {threads.length > 0 && visible.length === 0 && <div className="thread-empty">{t('sidebar.noMatchingQuery', { query: query.trim() })}</div>}
        {pinned.length > 0 && (
          <>
            <div className="side-label">{t('sidebar.pinned')}</div>
            {pinned.map((thread) => (
              <ThreadRow key={thread.id} thread={thread} active={thread.id === activeId} onSelect={onSelect} onTogglePin={onTogglePin} onRename={onRename} onRemove={onRemove} onFork={onFork} />
            ))}
          </>
        )}
        {groups.map((group) => (
          <div key={group.name} className="thread-group">
            <div className="side-label">{t(group.name)}</div>
            {group.items.map((thread) => (
              <ThreadRow key={thread.id} thread={thread} active={thread.id === activeId} onSelect={onSelect} onTogglePin={onTogglePin} onRename={onRename} onRemove={onRemove} onFork={onFork} />
            ))}
          </div>
        ))}
      </div>

      <div className="sidebar-foot">
        <button type="button" className="foot-btn" data-testid="open-cost" onClick={onOpenCost}>
          <Wallet size={15} />
          <span className="foot-text">{costLoaded ? t('sidebar.todayCost', { amount: formatMoney(costToday ?? 0) }) : t('sidebar.usageAndCost')}</span>
        </button>
        <button type="button" className="foot-btn" data-testid="open-settings" onClick={onOpenSettings}>
          <Settings size={15} /><span className="foot-text">{t('common.settings')}</span>
        </button>
        <button type="button" className="icon-btn" title={t('sidebar.toggleTheme')} aria-label={t('sidebar.toggleThemeLabel')} data-testid="toggle-theme" onClick={onToggleTheme}>
          {theme === 'light' ? <Moon size={15} /> : <Sun size={15} />}
        </button>
      </div>
    </nav>
  )
}

function ThreadRow({ thread, active, onSelect, onTogglePin, onRename, onRemove, onFork }: {
  thread: ThreadData
  active: boolean
  onSelect: (sessionId: string) => void
  onTogglePin: (sessionId: string) => void
  onRename: (sessionId: string, title: string) => void
  onRemove: (sessionId: string) => void
  onFork: (sessionId: string) => void
}): React.JSX.Element {
  const { t } = useI18n()
  const [editing, setEditing] = useState(false)
  const status = thread.state?.status
  // 需要你出面的（待确认、阻塞）用脉冲点强调；其它状态点安安静静待着
  const urgent = status === 'awaiting' || status === 'blocked'
  if (editing) {
    return (
      <div className="thread-item thread-item-editing" role="listitem" data-testid="thread-item" data-session-id={thread.id} data-status={status ?? 'idle'}>
        <input
          className="title-input"
          data-testid="thread-rename-input"
          defaultValue={thread.draft && thread.title === '新任务' ? t('sidebar.newTask') : thread.title}
          autoFocus
          onFocus={(event) => event.currentTarget.select()}
          onBlur={(event) => { setEditing(false); if (event.currentTarget.value.trim()) onRename(thread.id, event.currentTarget.value) }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Enter') event.currentTarget.blur()
            if (event.key === 'Escape') { event.stopPropagation(); setEditing(false) }
          }}
        />
      </div>
    )
  }
  return (
    <div
      className={`thread-item ${active ? 'thread-item-active' : ''} ${thread.unread ? 'thread-item-unread' : ''} ${thread.draft ? 'thread-item-draft' : ''}`}
      role="listitem"
      data-testid="thread-item"
      data-session-id={thread.id}
      data-status={status ?? 'idle'}
    >
      <button type="button" className="thread-main" onClick={() => onSelect(thread.id)} title={thread.draft && thread.title === '新任务' ? t('sidebar.newTask') : thread.title}>
        <span className="thread-dot"><StatusDot status={status} pulse={urgent} /></span>
        <span className="thread-title">{thread.draft && thread.title === '新任务' ? t('sidebar.newTask') : thread.title}</span>
        {thread.isolation === 'worktree' && <span className="thread-tag" title={t('sidebar.worktreeTagTitle')}>{t('common.worktree')}</span>}
        {thread.parallelGroupId && <span className="thread-tag thread-tag-parallel" title={thread.model ?? ''}>{t('parallel.tag')}{thread.model ? ` · ${thread.model}` : ''}</span>}
      </button>
      {/* 未读的点常驻在右边缘：放进悬停才出现的操作组里等于没标 */}
      {thread.unread && <span className="unread-dot" title={t('sidebar.unread')} />}
      <span className="thread-actions">
        <button type="button" className="icon-btn icon-btn-xs" title={thread.pinned ? t('sidebar.unpin') : t('sidebar.pin')} aria-label={thread.pinned ? t('sidebar.unpin') : t('sidebar.pin')}
          data-testid="pin-thread" onClick={() => onTogglePin(thread.id)}>
          {thread.pinned ? <PinOff size={13} /> : <Pin size={13} />}
        </button>
        <button type="button" className="icon-btn icon-btn-xs" title={t('common.rename')} aria-label={t('common.rename')} data-testid="rename-thread" onClick={() => setEditing(true)}>
          <Pencil size={13} />
        </button>
        {!thread.draft && (
          <button type="button" className="icon-btn icon-btn-xs" title={t('sidebar.forkTask')} aria-label={t('sidebar.forkTask')} data-testid="fork-thread" onClick={() => onFork(thread.id)}>
            <Copy size={13} />
          </button>
        )}
        <button type="button" className="icon-btn icon-btn-xs icon-btn-danger" title={t('sidebar.deleteTask')} aria-label={t('sidebar.deleteTask')} data-testid="remove-thread" onClick={() => onRemove(thread.id)}>
          <Trash2 size={13} />
        </button>
      </span>
    </div>
  )
}
