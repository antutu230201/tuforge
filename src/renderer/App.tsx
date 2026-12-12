import { useEffect, useRef, useState } from 'react'
import { Plus, Settings, Sun, Moon, ArrowUp, FolderOpen, Cpu, Wrench, X, Sparkles, MoonStar } from 'lucide-react'

interface Settings {
  preset: string
  baseUrl: string
  apiKey: string
  model: string
  workspace: string
}

interface ChatItem {
  kind: 'user' | 'assistant' | 'tool' | 'error' | 'usage'
  text: string
}

interface Session {
  id: string
  title: string
  items: ChatItem[]
}

interface Approval {
  id: string
  name: string
  args: Record<string, unknown>
}

declare global {
  interface Window {
    tuforge: {
      getSettings: () => Promise<Settings>
      saveSettings: (s: Settings) => Promise<boolean>
      pickWorkspace: () => Promise<string>
      importCcswitch: () => Promise<{baseUrl:string;apiKey:string;model:string;source:string}|null>
      sendChat: (sessionId: string, text: string) => Promise<boolean>
      resetChat: (sessionId: string) => Promise<boolean>
      respondApproval: (id: string, ok: boolean) => Promise<boolean>
      onChatEvent: (cb: (event: never) => void) => void
    }
  }
}

const PRESET_OPTIONS = [
  { id: 'bailian', label: '阿里云百炼', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'deepseek-v4.1-flash-1017' },
  { id: 'deepseek', label: 'DeepSeek 官方', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { id: 'opencode-go', label: 'OpenCode Go', baseUrl: 'https://opencode.ai/zen/go/v1', model: 'deepseek-v4.1-flash' },
  { id: 'custom', label: '自定义', baseUrl: '', model: '' }
]

export default function App(): React.JSX.Element {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [showSettings, setShowSettings] = useState(false)
  const [sessions, setSessions] = useState<Session[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('tuforge-sessions') ?? '[]') as Session[]
      return saved.length ? saved : [{ id: crypto.randomUUID(), title: '新会话', items: [] }]
    } catch {
      return [{ id: crypto.randomUUID(), title: '新会话', items: [] }]
    }
  })
  const [activeId, setActiveId] = useState<string>(() => sessions[0].id)
  const items = sessions.find((x) => x.id === activeId)?.items ?? []
  const setItems = (updater: (prev: ChatItem[]) => ChatItem[]): void => {
    setSessions((prev) =>
      prev.map((x) => (x.id === activeId ? { ...x, items: updater(x.items).slice(-200) } : x))
    )
  }
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [approval, setApproval] = useState<Approval | null>(null)
  const [nightQueue, setNightQueue] = useState(false)
  const [theme, setTheme] = useState<'dark'|'light'>(() => (localStorage.getItem('tuforge-theme') as 'dark'|'light') || 'dark')
  useEffect(() => { document.documentElement.dataset.theme = theme; localStorage.setItem('tuforge-theme', theme) }, [theme])
  const [queued, setQueued] = useState<string | null>(null)
  const inDiscount = (): boolean => { const h = new Date().getHours(); return h >= 22 || h < 8 }
  const bottomRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    window.tuforge.getSettings().then(setSettings)
    window.tuforge.onChatEvent((e: never) => {
      const event = e as { type: string; [k: string]: unknown }
      if (event.type === 'token') {
        setItems((prev) => {
          const last = prev[prev.length - 1]
          if (last?.kind === 'assistant' && last.text.endsWith('▍')) {
            return [...prev.slice(0, -1), { kind: 'assistant', text: last.text.slice(0, -1) + String(event.text) + '▍' }]
          }
          return [...prev, { kind: 'assistant', text: String(event.text) + '▍' }]
        })
      } else if (event.type === 'assistant') {
        const msg = event.message as { content: string }
        setItems((prev) => {
          const last = prev[prev.length - 1]
          if (last?.kind === 'assistant' && last.text.endsWith('▍')) {
            return msg.content
              ? [...prev.slice(0, -1), { kind: 'assistant', text: msg.content }]
              : prev.slice(0, -1)
          }
          return msg.content ? [...prev, { kind: 'assistant', text: msg.content }] : prev
        })
      } else if (event.type === 'tool-start') {
        setItems((prev) => [...prev, { kind: 'tool', text: `🔧 ${event.name} ${JSON.stringify(event.args).slice(0, 120)}` }])
      } else if (event.type === 'approval-request') {
        setApproval({ id: event.id as string, name: event.name as string, args: event.args as Record<string, unknown> })
      } else if (event.type === 'compacted') {
        setItems((prev) => [...prev, { kind: 'usage', text: `上下文已压缩：约 ${event.before} → ${event.after} tokens` }])
      } else if (event.type === 'error') {
        setItems((prev) => [...prev, { kind: 'error', text: String(event.message) }])
        setBusy(false)
      } else if (event.type === 'usage') {
        const u = event.usage as { totalTokens: number }
        setItems((prev) => [...prev, { kind: 'usage', text: `本次任务用量：${u.totalTokens} tokens` }])
        setBusy(false)
      }
    })
  }, [])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
    localStorage.setItem('tuforge-sessions', JSON.stringify(sessions))
  }, [items, sessions])

  const send = async (override?: string): Promise<void> => {
    if ((!input.trim() && !override) || busy) return
    if (nightQueue && !override && !inDiscount()) {
      setQueued(input)
      setInput('')
      setItems((prev) => [...prev, { kind: 'usage', text: '🌙 已排队：22:00 夜间折扣时段自动发送（百炼 5 折 / 千帆 2 折）' }])
      return
    }
    const text = override ?? input
    setInput('')
    setBusy(true)
    setItems((prev) => [...prev, { kind: 'user', text }])
    try {
      setSessions((prev) =>
        prev.map((x) =>
          x.id === activeId && x.title === '新会话' ? { ...x, title: text.slice(0, 24) } : x
        )
      )
      await window.tuforge.sendChat(activeId, text)
    } catch (err) {
      setItems((prev) => [...prev, { kind: 'error', text: err instanceof Error ? err.message : String(err) }])
      setBusy(false)
    }
  }

  useEffect(() => {
    if (!queued) return
    const t = setInterval(() => {
      if (inDiscount()) { const q = queued; setQueued(null); void send(q) }
    }, 30000)
    return () => clearInterval(t)
  })

  if (!settings) return <div className="layout"><div className="empty">加载中…</div></div>

  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="logo"><span className="logo-mark">T</span>TuForge</div>
        <button
          className="new-chat"
          onClick={() => {
            const id = crypto.randomUUID()
            setSessions((prev) => [{ id, title: '新会话', items: [] }, ...prev])
            setActiveId(id)
          }}
        >
          <Plus size={16}/> 新会话
        </button>
        <div className="session-list">
          {sessions.map((x) => (
            <div
              key={x.id}
              className={`session-item ${x.id === activeId ? 'active' : ''}`}
              onClick={() => setActiveId(x.id)}
            >
              <span className="session-title">{x.title}</span>
              <button
                className="session-del"
                onClick={(e) => {
                  e.stopPropagation()
                  window.tuforge.resetChat(x.id)
                  setSessions((prev) => {
                    const next = prev.filter((y) => y.id !== x.id)
                    if (!next.length) {
                      const id = crypto.randomUUID()
                      setActiveId(id)
                      return [{ id, title: '新会话', items: [] }]
                    }
                    if (x.id === activeId) setActiveId(next[0].id)
                    return next
                  })
                }}
              >
                <X size={14}/>
              </button>
            </div>
          ))}
          <div className="meta"><FolderOpen size={13}/> {settings.workspace || '未选择工作区'}</div>
          <div className="meta"><Cpu size={13}/> {settings.model}</div>
        </div>
        <div className="sidebar-foot">
          <button className="foot-btn" onClick={() => setShowSettings(!showSettings)}><Settings size={16}/> 设置</button>
          <button className="foot-btn icon-only" title={theme==='dark'?'切换白天':'切换夜间'} onClick={() => setTheme(theme==='dark'?'light':'dark')}>{theme==='dark'?<Sun size={16}/>:<Moon size={16}/>}</button>
        </div>
      </aside>
      <main className="main">
        <header className="topbar">
          <span className="topbar-title">{sessions.find((x)=>x.id===activeId)?.title ?? 'TuForge'}</span>
          <span className="model-chip"><Sparkles size={13}/> {settings.model}</span>
        </header>
        {showSettings && (
          <div className="settings">
            <label>服务商
              <select
                value={settings.preset}
                onChange={(e) => {
                  const p = PRESET_OPTIONS.find((o) => o.id === e.target.value)!
                  setSettings({ ...settings, preset: p.id, baseUrl: p.baseUrl || settings.baseUrl, model: p.model || settings.model })
                }}
              >
                {PRESET_OPTIONS.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
              </select>
            </label>
            <label>接口地址<input value={settings.baseUrl} onChange={(e) => setSettings({ ...settings, baseUrl: e.target.value })} /></label>
            <label>API Key<input type="password" value={settings.apiKey} placeholder="只存本地" onChange={(e) => setSettings({ ...settings, apiKey: e.target.value })} /></label>
            <label>模型<input value={settings.model} onChange={(e) => setSettings({ ...settings, model: e.target.value })} /></label>
            <label>工作区
              <span className="row">
                <input value={settings.workspace} onChange={(e) => setSettings({ ...settings, workspace: e.target.value })} />
                <button onClick={async () => {
                  const dir = await window.tuforge.pickWorkspace()
                  if (dir) setSettings({ ...settings, workspace: dir })
                }}>选择…</button>
              </span>
            </label>
            <button onClick={async () => {
              const got = await window.tuforge.importCcswitch()
              if (got) setSettings({ ...settings, preset: 'custom', baseUrl: got.baseUrl || settings.baseUrl, apiKey: got.apiKey || settings.apiKey, model: got.model || settings.model })
              else alert('没找到 cc-switch / Claude Code / Codex 配置')
            }}>从 cc-switch 导入</button>
            <button className="primary" onClick={async () => {
              await window.tuforge.saveSettings(settings)
              setShowSettings(false)
            }}>保存设置</button>
          </div>
        )}
        <div className="chat">
          {items.length === 0 && (
            <div className="empty">
              <h1>今天想做点什么？</h1>
              <p>选好工作区，填好 API Key，然后描述任务</p>
              <div className="chips">
                {['看看这个项目是做什么的','帮我修一个 bug','给代码加测试','解释这段代码'].map((t) => (
                  <button key={t} className="chip" onClick={() => setInput(t)}>{t}</button>
                ))}
              </div>
            </div>
          )}
          {items.map((item, i) => (
            <div key={i} className={`msg ${item.kind}`}>{item.kind==='tool' ? <><Wrench size={13}/> {item.text.replace('🔧 ','')}</> : item.text}</div>
          ))}
          {busy && <div className="msg tool">思考中…</div>}
          <div ref={bottomRef} />
        </div>
        {approval && (
          <div className="approval">
            <div>Agent 请求执行 <b>{approval.name}</b>{approval.args.path ? ` — ${String(approval.args.path)}` : ''}</div>
            {approval.name === 'edit_file' ? (
              <pre className="diff">
                {String(approval.args.old_text ?? '').split('\n').map((l, i) => (
                  <div key={`o${i}`} className="del">- {l}</div>
                ))}
                {String(approval.args.new_text ?? '').split('\n').map((l, i) => (
                  <div key={`n${i}`} className="add">+ {l}</div>
                ))}
              </pre>
            ) : (
              <pre>{JSON.stringify(approval.args, null, 2).slice(0, 800)}</pre>
            )}
            <span className="row">
              <button className="primary" onClick={() => { window.tuforge.respondApproval(approval.id, true); setApproval(null) }}>允许</button>
              <button onClick={() => { window.tuforge.respondApproval(approval.id, false); setApproval(null) }}>拒绝</button>
            </span>
          </div>
        )}
        <div className="composer-wrap"><div className="composer">
          <input
            value={input}
            placeholder="描述你想让 agent 做的事…"
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && send()}
          />
          <label className="night-toggle" title="非折扣时段先排队，22:00 自动发送">
            <input type="checkbox" checked={nightQueue} onChange={(e) => setNightQueue(e.target.checked)} /> <MoonStar size={14}/> 夜间排队
          </label>
          {queued && <button onClick={() => setQueued(null)}>取消排队</button>}
          <button className="primary send-btn" onClick={() => send()} disabled={busy}><ArrowUp size={18}/></button>
        </div></div>
      </main>
    </div>
  )
}
