// 输入框：发消息、排队追问、@ 引用文件、/ 命令、图片附件、工作环境和模式开关。
import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
import {
  ArrowUp, Columns3, FolderRoot, GitBranch, LayoutTemplate, ListChecks, Mic, MoonStar, Paperclip, ShieldAlert, ShieldCheck, Square, Trash2, X, Clock
} from 'lucide-react'
import type { IsolationMode, Settings } from '../../shared/types'
import type { FollowUp } from '../logic/threads'
import { suggestCommands, type Command } from '../logic/commands'
import { api, errorMessage } from '../api'
import { ModelPicker } from './ModelPicker'
import { useI18n } from '../i18n'
import { Popover } from './ui'
import { PRESET_OPTIONS } from '../presets'
import { builtinTemplates, type TaskTemplate } from '../logic/templates'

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
  settings, onSaveSettings, planMode, onPlanMode, nightQueue, onNightMode, permissionMode, onPermissionMode, sessionId, onOpenAutomations, onToast, onApproval, onParallel, customTemplates, onSaveTemplate, onDeleteTemplate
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
  /** 并行派发：同一任务发给选中的 2–3 个模型 */
  onParallel: (models: string[]) => void
  customTemplates: TaskTemplate[]
  onSaveTemplate: (name: string, text: string) => void
  onDeleteTemplate: (id: string) => void
}): React.JSX.Element {
  const { lang, t } = useI18n()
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
  const [parallelOpen, setParallelOpen] = useState(false)
  const [parallelModels, setParallelModels] = useState<string[]>([])
  const [templatesOpen, setTemplatesOpen] = useState(false)
  const [templateName, setTemplateName] = useState('')
  const modelOptions = [...new Set([settings.model, ...PRESET_OPTIONS.map((o) => o.model)].filter(Boolean))]
  const toggleModel = (model: string): void =>
    setParallelModels((prev) => (prev.includes(model) ? prev.filter((m) => m !== model) : prev.length >= 3 ? prev : [...prev, model]))

  useEffect(() => () => { recorderRef.current?.stream.getTracks().forEach((t) => t.stop()) }, [])

  /** 说一句，录完转成文字接在输入框后面 */
  const toggleVoice = async (): Promise<void> => {
    if (recorderRef.current) {
      recorderRef.current.stop()
      return
    }
    if (transcribing) return
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      onToast(t('composer.voiceUnsupported'), 'error')
      return
    }
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch {
      onToast(t('composer.voiceNoPermission'), 'error')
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
    onToast(t('composer.voiceRecordingToast'), 'info')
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
    const commands = suggestCommands(text, caret, lang)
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
      onToast(t('composer.imageTooLarge'), 'error')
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
              <Clock size={12} />{t('composer.queuedItem', { index: i + 1, text: followUp.text.slice(0, 40) })}
              <button type="button" title={t('composer.cancelQueuedTitle')} onClick={() => onUnqueue(followUp.id)} aria-label={t('app.cancelQueue')}><X size={12} /></button>
            </span>
          ))}
        </div>
      )}
      <div className={`composer ${menu ? 'composer-menu-open' : ''}`} ref={wrapRef} onDragOver={(event) => event.preventDefault()} onDrop={onDrop}>
        {image && (
          <div className="attach-chip">
            <img src={image} alt={t('composer.attachmentPreview')} className="attach-thumb" />
            <button type="button" onClick={() => setImage(null)} aria-label={t('composer.removeAttachment')}><X size={12} /></button>
          </div>
        )}
        <textarea
          ref={inputRef}
          rows={1}
          value={value}
          data-testid="composer-input"
          placeholder={busy ? t('composer.placeholderBusy') : t('composer.placeholder')}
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
            <label className="icon-btn" title={t('composer.addImage')}>
              <Paperclip size={16} />
              <input type="file" accept="image/*" hidden data-testid="attach-input" onChange={(event) => { addImage(event.target.files?.[0]); event.target.value = '' }} />
            </label>
            <button type="button" className={`icon-btn ${listening ? 'icon-btn-on' : ''}`} title={listening ? t('composer.voiceRecording') : transcribing ? t('composer.voiceTranscribing') : t('composer.voiceInputTitle')}
              aria-label={t('composer.voiceInput')} aria-pressed={listening} data-testid="voice-input" onClick={() => { void toggleVoice() }}>
              <Mic size={16} />
            </button>
            {isolationLocked ? (
              <span className="pill pill-static" data-testid="isolation-badge" title={isolation === 'worktree' ? t('composer.isolationWorktreeTitle') : t('composer.isolationLocalTitle')}>
                {isolation === 'worktree' ? <GitBranch size={13} /> : <FolderRoot size={13} />}
                {isolation === 'worktree' ? t('common.worktree') : t('common.local')}
              </span>
            ) : (
              <span className="pill-group" role="radiogroup" aria-label={t('composer.environment')} data-testid="isolation-switch">
                <button type="button" role="radio" aria-checked={isolation === 'local'} className={`pill ${isolation === 'local' ? 'pill-on' : ''}`}
                  title={t('composer.localTitle')} onClick={() => onIsolationChange('local')}>
                  <FolderRoot size={13} />{t('common.local')}
                </button>
                <button type="button" role="radio" aria-checked={isolation === 'worktree'} className={`pill ${isolation === 'worktree' ? 'pill-on' : ''}`}
                  title={t('composer.worktreeTitle')} data-testid="isolation-worktree" onClick={() => onIsolationChange('worktree')}>
                  <GitBranch size={13} />{t('common.worktree')}
                </button>
              </span>
            )}
            <button type="button" className={`pill ${planMode ? 'pill-on' : ''}`} data-testid="plan-mode" title={t('composer.planModeTitle')}
              onClick={() => onPlanMode(!planMode)}>
              <ListChecks size={13} />{t('composer.planMode')}
            </button>
            <button type="button" className={`pill ${nightQueue ? 'pill-on' : ''}`} data-testid="night-queue" title={t('composer.nightQueueTitle')}
              onClick={() => onNightMode(!nightQueue)}>
              <MoonStar size={13} />{t('composer.nightQueue')}
            </button>
            <button type="button" className="pill" data-testid="permission-mode" title={t('composer.permissionTitle')}
              onClick={() => onPermissionMode(auto ? 'ask' : 'auto')}>
              {auto ? <ShieldAlert size={13} /> : <ShieldCheck size={13} />}{auto ? t('composer.autoRun') : t('composer.askEach')}
            </button>
            <span className="composer-pop-wrap">
              <button type="button" className={`pill ${parallelOpen ? 'pill-on' : ''}`} data-testid="parallel-btn" title={t('parallel.title')}
                aria-haspopup="menu" aria-expanded={parallelOpen} onClick={() => { setParallelOpen((v) => !v); setTemplatesOpen(false) }}>
                <Columns3 size={13} />{t('parallel.button')}
              </button>
              {parallelOpen && (
                <Popover onClose={() => setParallelOpen(false)} up boundaryRef={wrapRef} className="parallel-menu">
                  <div className="menu-heading">{t('parallel.pick')}</div>
                  {modelOptions.map((model) => (
                    <button key={model} type="button" role="menuitemcheckbox" aria-checked={parallelModels.includes(model)}
                      data-testid={`parallel-model-${model}`}
                      className={`menu-item ${parallelModels.includes(model) ? 'menu-item-selected' : ''}`}
                      onClick={() => toggleModel(model)}>
                      <span className="menu-text">{model}</span>
                      <span className="menu-hint">{parallelModels.includes(model) ? '✓' : ''}</span>
                    </button>
                  ))}
                  <button type="button" className="btn btn-primary parallel-dispatch" data-testid="parallel-dispatch"
                    disabled={parallelModels.length < 2}
                    onClick={() => {
                      if (!value.trim()) { onToast(t('parallel.needText'), 'info'); return }
                      setParallelOpen(false)
                      onParallel(parallelModels)
                    }}>
                    {t('parallel.dispatch', { count: parallelModels.length })}
                  </button>
                </Popover>
              )}
            </span>
            <span className="composer-pop-wrap">
              <button type="button" className={`pill ${templatesOpen ? 'pill-on' : ''}`} data-testid="templates-btn" title={t('templates.title')}
                aria-haspopup="menu" aria-expanded={templatesOpen} onClick={() => { setTemplatesOpen((v) => !v); setParallelOpen(false) }}>
                <LayoutTemplate size={13} />{t('templates.button')}
              </button>
              {templatesOpen && (
                <Popover onClose={() => setTemplatesOpen(false)} up boundaryRef={wrapRef} className="templates-menu">
                  <div className="menu-heading">{t('templates.builtin')}</div>
                  {builtinTemplates(lang).map((tpl) => (
                    <button key={tpl.id} type="button" role="menuitem" className="menu-item" data-testid={`template-${tpl.id}`}
                      onClick={() => { onChange(tpl.text); setTemplatesOpen(false); inputRef.current?.focus() }}>
                      <span className="menu-text">{tpl.name}</span>
                    </button>
                  ))}
                  {customTemplates.length > 0 && <div className="menu-heading">{t('templates.custom')}</div>}
                  {customTemplates.map((tpl) => (
                    <span key={tpl.id} className="template-row">
                      <button type="button" role="menuitem" className="menu-item" data-testid={`template-custom-${tpl.id}`}
                        onClick={() => { onChange(tpl.text); setTemplatesOpen(false); inputRef.current?.focus() }}>
                        <span className="menu-text">{tpl.name}</span>
                      </button>
                      <button type="button" className="icon-btn icon-btn-xs" aria-label={t('common.delete')} data-testid={`template-delete-${tpl.id}`}
                        onClick={() => onDeleteTemplate(tpl.id)}><Trash2 size={12} /></button>
                    </span>
                  ))}
                  <div className="template-save">
                    <input value={templateName} placeholder={t('templates.namePlaceholder')} data-testid="template-name"
                      onChange={(e) => setTemplateName(e.target.value)} />
                    <button type="button" className="btn" data-testid="template-save" disabled={!templateName.trim() || !value.trim()}
                      onClick={() => { onSaveTemplate(templateName.trim(), value); setTemplateName(''); onToast(t('templates.saved'), 'success') }}>
                      {t('templates.saveCurrent')}
                    </button>
                  </div>
                </Popover>
              )}
            </span>
          </div>
          <div className="composer-send">
            <ModelPicker settings={settings} onSave={onSaveSettings} onToast={onToast} />
            {busy && (
              <button type="button" className="send-btn send-btn-stop" data-testid="stop-btn" title={t('composer.stopTitle')} onClick={onStop}>
                <Square size={13} />
              </button>
            )}
            <button
              type="button"
              className="send-btn"
              data-testid="send-btn"
              disabled={!canSend}
              title={busy ? t('composer.queueTitle') : t('composer.sendTitle')}
              onClick={() => { setImage(null); onSend(image ?? undefined) }}
            >
              <ArrowUp size={17} />
            </button>
          </div>
        </div>
      </div>
      <div className="composer-hint">
        <span><kbd className="kbd">Enter</kbd> {t('composer.hintSend')}</span>
        <span><kbd className="kbd">Shift+Enter</kbd> {t('composer.hintNewline')}</span>
        <span><kbd className="kbd">Ctrl+Shift+M</kbd> {t('composer.hintModel')}</span>
        <button type="button" className="link-btn" onClick={onOpenAutomations}>{t('common.automations')}</button>
      </div>
    </div>
  )
}
