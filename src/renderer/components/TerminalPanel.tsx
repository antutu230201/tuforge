// 终端面板：在工作目录里跑命令，实时看输出。Agent 在后台启动的开发服务器也列在这里，可以停掉。
import { useEffect, useRef, useState } from 'react'
import { Loader2, Play, Square, Trash2 } from 'lucide-react'
import type { TaskSnapshot } from '../../shared/types'
import type { ThreadData } from '../logic/threads'
import { api, errorMessage } from '../api'
import { formatTime } from '../logic/format'
import { PanelShell } from './PanelShell'
import { useI18n } from '../i18n'

type ToastLevel = 'info' | 'success' | 'error'

/** 界面上每个任务最多留这么多字符的输出，够往回翻了 */
const MAX_VIEW = 200_000
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g

/** 去掉命令行程序输出的颜色、标题等转义序列，终端面板里只显示文字 */
export const stripAnsi = (text: string): string => text.replace(ANSI, '')

interface TerminalTask extends TaskSnapshot {
  output: string
}

export function TerminalPanel({ thread, onClose, onToast }: { thread: ThreadData; onClose: () => void; onToast: (message: string, level?: ToastLevel) => void }): React.JSX.Element {
  const { lang, t } = useI18n()
  const [tasks, setTasks] = useState<TerminalTask[]>([])
  const [selected, setSelected] = useState<number | null>(null)
  const [command, setCommand] = useState('')
  const [starting, setStarting] = useState(false)
  const outputRef = useRef<HTMLPreElement>(null)
  const tasksRef = useRef(tasks)
  tasksRef.current = tasks
  /** 已经拿全过存量输出的任务。没拿全之前收到的实时输出先不追加，免得和存量对不上 */
  const loaded = useRef(new Set<number>())

  const upsert = (id: number, patch: Partial<Omit<TerminalTask, 'id'>>, fresh?: TerminalTask): void => {
    setTasks((prev) => {
      const index = prev.findIndex((task) => task.id === id)
      if (index < 0) return fresh ? [...prev, fresh] : prev
      return prev.map((task, i) => (i === index ? { ...task, ...patch } : task))
    })
  }

  const report = (err: unknown): void => onToast(errorMessage(err), 'error')

  useEffect(() => {
    const unsubscribe = api().onChatEvent((event) => {
      if (event.type === 'terminal:data') {
        const current = tasksRef.current.find((task) => task.id === event.taskId)
        if (!current || !loaded.current.has(event.taskId)) return
        upsert(event.taskId, { output: (current.output + event.data).slice(-MAX_VIEW) })
      } else if (event.type === 'terminal:end') {
        upsert(event.taskId, { running: false, exitCode: event.exitCode })
      }
    })
    const sync = async (): Promise<void> => {
      let list: TaskSnapshot[]
      try {
        list = await api().terminalTasks()
      } catch {
        return
      }
      const withOutput = await Promise.all(list.map(async (task) => {
        if (loaded.current.has(task.id)) return tasksRef.current.find((item) => item.id === task.id) ?? { ...task, output: '' }
        try {
          const output = await api().readTerminal(task.id)
          loaded.current.add(task.id)
          return { ...task, output: output.slice(-MAX_VIEW) }
        } catch {
          return { ...task, output: '' }
        }
      }))
      setTasks((prev) => {
        // 界面上已经知道、但主进程列表里还没有的（刚启动的那一瞬间）留着
        const extra = prev.filter((task) => !list.some((item) => item.id === task.id))
        return [...withOutput, ...extra]
      })
      setSelected((currentId) => currentId ?? withOutput[0]?.id ?? null)
    }
    void sync()
    return unsubscribe
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 有新输出时贴着底部；用户往上翻了就不跟着走
  const current = tasks.find((task) => task.id === selected) ?? null
  useEffect(() => {
    const el = outputRef.current
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 60) el.scrollTop = el.scrollHeight
  }, [current?.output])

  const run = async (): Promise<void> => {
    const cmd = command.trim()
    if (!cmd) return
    setStarting(true)
    try {
      const task = await api().startTerminal(thread.id, cmd)
      loaded.current.add(task.id)
      upsert(task.id, {}, { ...task, output: '' })
      setSelected(task.id)
      setCommand('')
    } catch (err) {
      report(err)
    } finally {
      setStarting(false)
    }
  }

  const clearFinished = async (): Promise<void> => {
    try {
      await api().clearTerminal()
      for (const task of tasks) if (!task.running) loaded.current.delete(task.id)
      const alive = tasks.filter((task) => task.running)
      setTasks(alive)
      setSelected((currentId) => (alive.some((task) => task.id === currentId) ? currentId : alive[0]?.id ?? null))
    } catch (err) {
      report(err)
    }
  }

  return (
    <PanelShell title={t('terminal.title')} onClose={onClose} right={
      <button type="button" className="icon-btn icon-btn-xs" title={t('terminal.clearFinished')} aria-label={t('terminal.clearFinished')} data-testid="terminal-clear" onClick={() => { void clearFinished() }}>
        <Trash2 size={14} />
      </button>
    }>
      <form className="term-input" onSubmit={(event) => { event.preventDefault(); void run() }}>
        <input value={command} data-testid="terminal-input" placeholder={t('terminal.placeholder')} aria-label={t('terminal.commandLabel')}
          onChange={(event) => setCommand(event.target.value)} />
        <button type="submit" className="btn btn-primary" data-testid="terminal-run" disabled={starting || !command.trim()}><Play size={13} />{t('terminal.run')}</button>
      </form>
      <div className="term-tasks" role="tablist" aria-label={t('terminal.historyLabel')}>
        {tasks.length === 0 && (
          <div className="panel-empty">{t('terminal.empty')}</div>
        )}
        {tasks.map((task) => (
          <div key={task.id} className={`term-task ${task.id === selected ? 'term-task-on' : ''}`} data-testid="terminal-task">
            <button type="button" role="tab" aria-selected={task.id === selected} className="term-task-main" onClick={() => setSelected(task.id)} title={task.command}>
              <span className="term-task-dot">
                {task.running ? <Loader2 size={12} className="spin" /> : <span className={`status-dot ${task.exitCode === 0 ? 'status-done' : 'status-blocked'}`} />}
              </span>
              <span className="term-task-cmd">{task.command.split('\n')[0]}</span>
              <span className="term-task-meta">{task.running ? t('common.running') : t('terminal.exitCode', { code: task.exitCode ?? '' })} · {formatTime(task.startedAt, Date.now(), lang)}</span>
            </button>
            {task.running && (
              <button type="button" className="icon-btn icon-btn-xs icon-btn-danger" title={t('terminal.stop')} aria-label={t('terminal.stopTask')} data-testid="terminal-stop"
                onClick={() => { void api().stopTerminal(task.id).catch(report) }}>
                <Square size={12} />
              </button>
            )}
          </div>
        ))}
      </div>
      <pre className="term-output" ref={outputRef} data-testid="terminal-output">
        {current ? (stripAnsi(current.output) || (current.running ? t('terminal.waitingOutput') : t('terminal.noOutput'))) : ''}
      </pre>
    </PanelShell>
  )
}
