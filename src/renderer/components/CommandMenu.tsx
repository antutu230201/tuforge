// 命令菜单（Ctrl+K）：搜一下就能触发的界面操作和斜杠命令。
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { CornerDownLeft, Search } from 'lucide-react'
import { COMMANDS, type Command } from '../logic/commands'
import { Dialog } from './ui'

export interface AppCommand {
  id: string
  label: string
  /** 显示在右边的按键提示 */
  hint?: string
  run: () => void
}

type Entry =
  | { kind: 'app'; id: string; label: string; hint?: string; keywords: string; run: () => void }
  | { kind: 'slash'; id: string; command: Command; keywords: string }

export function CommandMenu({ appCommands, onSlash, onClose }: {
  appCommands: AppCommand[]
  onSlash: (command: Command) => void
  onClose: () => void
}): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [highlight, setHighlight] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)

  const entries = useMemo<Entry[]>(() => [
    ...appCommands.map((item) => ({ kind: 'app' as const, id: item.id, label: item.label, hint: item.hint, keywords: item.label.toLowerCase(), run: item.run })),
    ...COMMANDS.map((command) => ({ kind: 'slash' as const, id: `/${command.name}`, command, keywords: `${command.name} ${command.summary}`.toLowerCase() }))
  ], [appCommands])

  const keyword = query.trim().toLowerCase()
  const visible = useMemo(() => {
    if (!keyword) return entries
    // 完全匹配的排前面，其余按出现顺序
    return entries
      .map((entry) => ({ entry, exact: entry.keywords.startsWith(keyword) ? 0 : 1 }))
      .filter((item) => item.exact === 0 || item.entry.keywords.includes(keyword))
      .sort((a, b) => a.exact - b.exact)
      .map((item) => item.entry)
  }, [entries, keyword])

  useEffect(() => { setHighlight(0) }, [keyword])
  useEffect(() => {
    // 高亮项滚到可见范围
    const item = listRef.current?.querySelector<HTMLElement>('[data-highlight="true"]')
    item?.scrollIntoView({ block: 'nearest' })
  }, [highlight])

  const run = (entry: Entry | undefined): void => {
    if (!entry) return
    if (entry.kind === 'app') entry.run()
    else onSlash(entry.command)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (visible.length) setHighlight((highlight + (event.key === 'ArrowDown' ? 1 : -1) + visible.length) % visible.length)
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      run(visible[highlight])
    }
  }

  return (
    <Dialog title="命令菜单" onClose={onClose} width={600}>
      <div className="palette">
        <label className="palette-search">
          <Search size={16} />
          <input
            data-autofocus
            data-testid="command-input"
            value={query}
            placeholder="搜操作或命令，比如：终端、定时、review"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onKeyDown}
          />
          <kbd className="kbd">Enter</kbd>
        </label>
        <div className="palette-list" ref={listRef} role="listbox">
          {visible.length === 0 && <div className="palette-empty">没有匹配的命令</div>}
          {visible.map((entry, index) => {
            const on = index === highlight
            return (
              <button
                key={entry.id}
                type="button"
                role="option"
                aria-selected={on}
                aria-label={entry.kind === 'app' ? entry.label : `/${entry.command.name} ${entry.command.summary}`}
                data-testid="command-item"
                data-highlight={on}
                className={`palette-item ${on ? 'palette-item-on' : ''}`}
                onMouseMove={() => { if (!on) setHighlight(index) }}
                onClick={() => run(entry)}
              >
                {entry.kind === 'app' ? (
                  <>
                    <span className="palette-label">{entry.label}</span>
                    {entry.hint && <kbd className="kbd">{entry.hint}</kbd>}
                  </>
                ) : (
                  <>
                    <span className="palette-label"><span className="palette-slash">/{entry.command.name}</span><span className="palette-summary">{entry.command.summary}</span></span>
                  </>
                )}
                {on && <CornerDownLeft size={13} className="palette-enter" />}
              </button>
            )
          })}
        </div>
      </div>
    </Dialog>
  )
}
