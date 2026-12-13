// 输入框：发消息、排队追问、@ 引用文件、/ 命令、图片附件、工作环境和模式开关。
import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
import {
  ArrowUp, FolderRoot, GitBranch, ListChecks, Mic, MoonStar, Paperclip, ShieldAlert, ShieldCheck, Square, X, Clock
} from 'lucide-react'
import type { IsolationMode, Settings } from '../../shared/types'
import type { FollowUp } from '../logic/threads'
import { suggestCommands, type Command } from '../logic/commands'
import { api, errorMessage } from '../api'
import { ModelPicker } from './ModelPicker'
import { t, type Language } from '../i18n'
import { Popover } from './ui'

const MAX_IMAGE_BYTES = 4 * 1024 * 1024
const FILE_MENU_LIMIT = 8

/**
 * 语音输入走 MediaRecorder 录音 + 服务商转写接口。
 * 不用 webkitSpeechRecognition：它在 Chrome 里连 Google 云识别，Electron 没那个密钥，一调用就报 network。
 */

type Menu =
  | { kind: 'command'; items: Command[] }
  /** @ 引用：从 start 到光标是 "@查询词"，选中后替换成 "@路径 " */
  | { kind: 'file'; items: string[]; start: number; highlight: number }

type ToastLevel = 'info' | 'success' | 'error'

export function Composer({ value, onChange, onSend, onStop, busy, followUps, onUnqueue, isolation, isolationLocked, onIsolationChange,
  settings, onSaveSettings, language = 'zh', planMode, onPlanMode, nightQueue, onNightMode, permissionMode, onPermissionMode, sessionId, onOpenAutomations, onToast, onApproval
}: {
  value: string
  onChange: (value: string) => void
  /** 发送（图片只在没有排队时才会带上） */
  onSend: (image?: string) => void
  onStop: () => void
  /** 当前线程正在跑（运行中或等审批） */
  busy: boolean
  followUps: FollowUp[]
  onUnqueue: (id: string) => void
  isolation: IsolationMode
  /** 线程已经跑过：工作环境不能再换 */
  isolationLocked: boolean
  onIsolationChange: (mode: IsolationMode) => void
  settings: Settings
  language?: Language
  onSaveSettings: (patch: Partial<Settings>) => Promise<unknown> | unknown
  planMode: boolean
  onPlanMode: (next: boolean) => void
  nightQueue: boolean
  onNightMode: (next: boolean) => void
  permissionMode: 'auto' | 'ask'
  onPermissionMode: (mode: 'auto' | 'ask') => void
  sessionId: string
  onOpenAutomations: () => void
  onToast: (message: string, level?: ToastLevel) => void
  /** 有等你确认的调用时才传：空输入框里的回车 / Esc 就是允许 / 拒绝 */
  onApproval?: (ok: boolean) => void
}): React.JSX.Element {
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const [image, setImage] = useState<string | null>(null)
  const [menu, setMenu] = useState<Menu | null>(null)
  // 语音输入：录音中按钮高亮，再点一下结束并转写
  const [listening, setListening] = useState(false)
  const [transcribing, setTranscribing] = useState(false)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const valueRef = useRef(value)
  valueRef.current = value
  // 工作区文件列表：第一次打 @ 时去拿，之后复用
  const filesRef = useRef<string[] | null>(null)
  const canSend = Boolean(value.trim()) || Boolean(image)

  useEffect(() => () => { recorderRef.current?.stream.getTracks().forEach((t) => t.stop()) }, [])

  /** 说一句，录完转成文字接在输入框后面 */
  const toggleVoice = async (): Promise<void> => {
    if (recorderRef.current) {
      recorderRef.current.stop()
      return
    }
    if (transcribing) return
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      onToast('当前环境不支持录音。可以用系统输入法的语音输入代替。', 'error')
      return
    }
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch {
      onToast('没有麦克风权限，没法语音输入。在系统设置里允许 TuForge 用麦克风，或用系统输入法的语音输入。', 'error')
      return
    }
    const recorder = new MediaRecorder(stream)
    const chunks: Blob[] = []
    recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data) }
    recorder.onstop = () => {
      recorderRef.current = null
      setListening(false)
      stream.getTracks().forEach((t) => t.stop())
      void (async () => {
        setTranscribing(true)
        try {
          const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' })
          const bytes = new Uint8Array(await blob.arrayBuffer())
          let binary = ''
          for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
          const heard = await api().transcribeVoice(btoa(binary), blob.type)
          const base = valueRef.current.replace(/\s+$/, '')
          onChange(base ? `${base} ${heard}` : heard)
        } catch (err) {
          onToast(errorMessage(err), 'error')
        } finally {
          setTranscribing(false)
          inputRef.current?.focus()
        }
      })()
    }
    recorderRef.current = recorder
    setListening(true)
    recorder.start()
    onToast('正在录音，说完再点一下麦克风', 'info')
    inputRef.current?.focus()
  }

  // 输入多行时自动长高
  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`
  }, [value])

  // 新建任务、发完消息之后，App 广播这个事件把焦点送回输入框
  useEffect(() => {
    const focus = (): void => { if (document.activeElement !== inputRef.current) inputRef.current?.focus() }
    window.addEventListener('tuforge:focus-input', focus)
    return () => window.removeEventListener('tuforge:focus-input', focus)
  }, [])

  /** 每次输入后看看光标前是不是一条命令或者一个 @ 引用 */
  const updateMenu = (text: string, caret: number): void => {
    const commands = suggestCommands(text, caret)
    if (commands.length) {
      setMenu({ kind: 'command', items: commands })
      return
    }
    const at = /@([\w./\\-]*)$/.exec(text.slice(0, caret))
    if (at) {
      const query = at[1].toLowerCase()
      const ready = (all: string[]): void => {
        const items = all.filter((f) => f.toLowerCase().includes(query)).slice(0, FILE_MENU_LIMIT)
        setMenu(items.length ? { kind: 'file', items, start: caret - at[1].length - 1, highlight: 0 } : null)
      }
      if (filesRef.current) ready(filesRef.current)
      else api().listFiles(sessionId).then((all) => { filesRef.current = all; ready(all) }).catch(() => setMenu(null))
      return
    }
    setMenu(null)
  }

  const pickFile = (index: number): void => {
    if (menu?.kind !== 'file') return
    const file = menu.items[index]
    if (!file) return
    const el = inputRef.current
    const caret = el?.selectionStart ?? value.length
    onChange(`${value.slice(0, menu.start)}@${file} ${value.slice(caret)}`)
    setMenu(null)
    // 等输入框更新完再把光标放到引用后面
    requestAnimationFrame(() => {
      const box = inputRef.current
      if (!box) return
      const at = menu.start + file.length + 2
      box.focus()
      box.setSelectionRange(at, at)
    })
  }

  const pickCommand = (command: Command): void => {
    setMenu(null)
    if (command.action || !command.fill) {
      // 界面动作：把输入框换成光秃秃的命令，交给发送逻辑去执行
      onChange(`/${command.name}`)
      return
    }
    // 现成的话：填进输入框，光标放到末尾，用户可以接着补具体任务
    const at = value.search(/(?:^|\s)\/[\w-]*\s*$/)
    const base = at < 0 ? value : value.slice(0, at)
    const next = `${base}${base && !/\s$/.test(base) ? ' ' : ''}${command.fill}`
    onChange(next)
    requestAnimationFrame(() => {
      const box = inputRef.current
      if (box) {
        box.focus()
        box.setSelectionRange(next.length, next.length)
      }
    })
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    // 输入法选字时的按键是给候选词的
    if (event.nativeEvent.isComposing) return
    // 输入框空着：回车和 Esc 交给审批卡。刚发完消息焦点还留在这里，不用先点别处
    if (!value && !image && onApproval) {
      if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); onApproval(true); return }
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onApproval(false); return }
    }
    if (menu?.kind === 'file') {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const step = event.key === 'ArrowDown' ? 1 : -1
        setMenu({ ...menu, highlight: (menu.highlight + step + menu.items.length) % menu.items.length })
        return
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault()
        pickFile(menu.highlight)
        return
      }
    }
    if (event.key === 'Escape' && menu) {
      // 关掉菜单就好，别让 Esc 冒上去变成"停止任务"
      event.stopPropagation()
      setMenu(null)
      return
    }
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey || !event.shiftKey)) {
      // Enter 发送；Shift+Enter 换行；Ctrl+Enter 无论按没按 Shift 都发送
      event.preventDefault()
      setImage(null)
      // 命令菜单是跟着输入内容开的：发出去了就收起（尤其是直接执行的那种命令，输入框清空后不会再触发 onChange）
      setMenu(null)
      onSend(image ?? undefined)
    }
  }

  const addImage = (file: File | undefined): void => {
    if (!file) return
    if (!file.type.startsWith('image/')) {
      // 拖进来的不是图片：当成文件引用
      onChange(`${value}${value.endsWith(' ') || !value ? '' : ' '}@${file.name} `)
      return
    }
    if (file.size > MAX_IMAGE_BYTES) {
      onToast('图片不能超过 4 MB', 'error')
      return
    }
    const reader = new FileReader()
    reader.onload = () => setImage(String(reader.result))
    reader.readAsDataURL(file)
  }

  const onDrop = (event: DragEvent): void => {
    event.preventDefault()
    addImage(event.dataTransfer.files[0])
  }

  const auto = permissionMode !== 'ask'
  const save = (patch: Partial<Settings>): void => {
    Promise.resolve().then(() => onSaveSettings(patch)).catch((err: unknown) => onToast(errorMessage(err), 'error'))
  }

  return (
    <div className="composer-wrap">
      {followUps.length > 0 && (
        <div className="followup-queue" data-testid="followup-queue">
          {followUps.map((followUp, i) => (
            <span key={followUp.id} className="followup-chip" title={followUp.text}>
              <Clock size={12} />排队 {i + 1}：{followUp.text.slice(0, 40)}
              <button type="button" title="取消这条排队" onClick={() => onUnqueue(followUp.id)} aria-label="取消排队"><X size={12} /></button>
            </span>
          ))}
        </div>
      )}
      <div className={`composer ${menu ? 'composer-menu-open' : ''}`} ref={wrapRef} onDragOver={(event) => event.preventDefault()} onDrop={onDrop}>
        {image && (
          <div className="attach-chip">
            <img src={image} alt="附件预览" className="attach-thumb" />
            <button type="button" onClick={() => setImage(null)} aria-label="移除附件"><X size={12} /></button>
          </div>
        )}
        <textarea
          ref={inputRef}
          rows={1}
          value={value}
          data-testid="composer-input"
          placeholder={busy ? '任务运行中，现在输入的内容会在这一轮结束后自动发送' : t(language, 'composer.placeholder')}
          onChange={(event) => {
            onChange(event.target.value)
            updateMenu(event.target.value, event.target.selectionStart ?? event.target.value.length)
          }}
          onKeyDown={onKeyDown}
          onPaste={(event) => { addImage([...event.clipboardData.files].find((f) => f.type.startsWith('image/'))) }}
        />
        {menu && (
          <Popover
            onClose={() => setMenu(null)}
            up
            boundaryRef={wrapRef}
            className={`composer-menu ${menu.kind === 'file' ? 'composer-menu-files' : ''}`}
          >
            {menu.kind === 'command' ? (
              menu.items.map((command) => (
                <button key={command.name} type="button" role="menuitem" className="menu-item" onClick={() => pickCommand(command)}>
                  <span className="menu-text menu-command">/{command.name}</span>
                  <span className="menu-hint">{command.summary}</span>
                </button>
              ))
            ) : (
              menu.items.map((file, i) => (
                <button
                  key={file}
                  type="button"
                  role="menuitem"
                  className={`menu-item ${i === menu.highlight ? 'menu-item-selected' : ''}`}
                  onMouseEnter={() => setMenu({ ...menu, highlight: i })}
                  onClick={() => pickFile(i)}
                >
                  <span className="menu-text menu-file">{file}</span>
                </button>
              ))
            )}
          </Popover>
        )}
        <div className="composer-bar">
          <div className="composer-tools">
            <label className="icon-btn" title="添加图片附件">
              <Paperclip size={16} />
              <input type="file" accept="image/*" hidden data-testid="attach-input" onChange={(event) => { addImage(event.target.files?.[0]); event.target.value = '' }} />
            </label>
            <button type="button" className={`icon-btn ${listening ? 'icon-btn-on' : ''}`} title={listening ? '正在录音，点一下结束并转成文字' : transcribing ? '正在转写…' : '语音输入（录音后用当前服务商转写）'}
              aria-label="语音输入" aria-pressed={listening} data-testid="voice-input" onClick={() => { void toggleVoice() }}>
              <Mic size={16} />
            </button>
            {isolationLocked ? (
              <span className="pill pill-static" data-testid="isolation-badge" title={isolation === 'worktree' ? '这个任务在独立的 git 工作树里进行' : '这个任务直接修改项目目录'}>
                {isolation === 'worktree' ? <GitBranch size={13} /> : <FolderRoot size={13} />}
                {isolation === 'worktree' ? '工作树' : '本地'}
              </span>
            ) : (
              <span className="pill-group" role="radiogroup" aria-label="工作环境" data-testid="isolation-switch">
                <button type="button" role="radio" aria-checked={isolation === 'local'} className={`pill ${isolation === 'local' ? 'pill-on' : ''}`}
                  title="直接在项目目录里修改" onClick={() => onIsolationChange('local')}>
                  <FolderRoot size={13} />本地
                </button>
                <button type="button" role="radio" aria-checked={isolation === 'worktree'} className={`pill ${isolation === 'worktree' ? 'pill-on' : ''}`}
                  title="为这个任务单独建一个 git 工作树和分支，不影响你正在改的代码" data-testid="isolation-worktree" onClick={() => onIsolationChange('worktree')}>
                  <GitBranch size={13} />工作树
                </button>
              </span>
            )}
            <button type="button" className={`pill ${planMode ? 'pill-on' : ''}`} data-testid="plan-mode" title="先让 Agent 出计划，你确认后再动手"
              onClick={() => onPlanMode(!planMode)}>
              <ListChecks size={13} />计划模式
            </button>
            <button type="button" className={`pill ${nightQueue ? 'pill-on' : ''}`} data-testid="night-queue" title="不在折扣时段的话先排队，到点自动发送"
              onClick={() => onNightMode(!nightQueue)}>
              <MoonStar size={13} />夜间排队
            </button>
            <button type="button" className="pill" data-testid="permission-mode" title="自动执行：改文件、跑命令不用逐个确认。逐个审批：每个写操作都要你点允许"
              onClick={() => onPermissionMode(auto ? 'ask' : 'auto')}>
              {auto ? <ShieldAlert size={13} /> : <ShieldCheck size={13} />}{auto ? '自动执行' : '逐个审批'}
            </button>
          </div>
          <div className="composer-send">
            <ModelPicker settings={settings} onSave={onSaveSettings} onToast={onToast} />
            {busy && (
              <button type="button" className="send-btn send-btn-stop" data-testid="stop-btn" title="停止当前任务（Esc）" onClick={onStop}>
                <Square size={13} />
              </button>
            )}
            <button
              type="button"
              className="send-btn"
              data-testid="send-btn"
              disabled={!canSend}
              title={busy ? '排队：这一轮结束后自动发送' : '发送（Enter 或 Ctrl+Enter）'}
              onClick={() => { setImage(null); onSend(image ?? undefined) }}
            >
              <ArrowUp size={17} />
            </button>
          </div>
        </div>
      </div>
      <div className="composer-hint">
        <span><kbd className="kbd">Enter</kbd> 发送</span>
        <span><kbd className="kbd">Shift+Enter</kbd> 换行</span>
        <span><kbd className="kbd">Ctrl+Shift+M</kbd> 模型</span>
        <button type="button" className="link-btn" onClick={onOpenAutomations}>定时任务</button>
      </div>
    </div>
  )
}
