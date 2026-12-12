import { useEffect, useRef, useState } from 'react'
import { marked } from 'marked'
import hljs from 'highlight.js/lib/common'
marked.use({ renderer: { code({text, lang}: {text:string; lang?:string}) { const l = lang && hljs.getLanguage(lang) ? lang : 'plaintext'; return `<pre><code class="hljs language-${l}">${hljs.highlight(text,{language:l}).value}</code></pre>` } } })
import { Plus, Square, Search, FolderTree, ShieldCheck, ShieldAlert, Terminal, GitBranch, Mic, Paperclip, Copy, RotateCcw, Download, Settings, Sun, Moon, ArrowUp, FolderOpen, Cpu, Wrench, X, Sparkles, MoonStar, KeyRound, Check, ChevronRight, ChevronLeft, Hammer, Pin, PinOff } from 'lucide-react'

interface Settings {
  permissionMode?: string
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
  pinned?: boolean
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
      sendChat: (sessionId: string, text: string, image?: string) => Promise<boolean>
      stopChat: () => Promise<boolean>
      runTerminal: (cmd: string) => Promise<string>
      gitPanel: () => Promise<string>
      restoreCheckpoint: () => Promise<string>
      testConnection: () => Promise<{ok:boolean;models?:string[];message?:string}>
      listFiles: () => Promise<string[]>
      readFile: (rel: string) => Promise<string>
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
  { id: 'xfyun', label: '讯飞星辰', baseUrl: 'https://maas-api.cn-huabei-1.xf-yun.com/v2', model: 'spark-x2.6' },
  { id: 'tokenrhythm', label: 'TokenRhythm', baseUrl: 'https://tokenrhythm.studio/v1', model: 'xing4.1-preview' },
  { id: 'custom', label: '自定义', baseUrl: '', model: '' }
]

const THEMES = [
  { id: 'light', label: '浅色', swatch: 'linear-gradient(135deg,#ffffff 55%,#0d0d0d 55%)' },
  { id: 'dark', label: '深色', swatch: 'linear-gradient(135deg,#212121 55%,#ececec 55%)' },
  { id: 'system', label: '跟随系统', swatch: 'linear-gradient(90deg,#ffffff 50%,#212121 50%)' },
  { id: 'green', label: '护眼绿', swatch: 'linear-gradient(135deg,#eef4ea 55%,#5b8c5a 55%)' },
  { id: 'cyber', label: '赛博紫', swatch: 'linear-gradient(135deg,#17122b 55%,#a855f7 55%)' },
  { id: 'classic', label: '经典蓝', swatch: 'linear-gradient(135deg,#eef4fb 55%,#2b7cd3 55%)' },
  { id: 'aurora', label: '炫彩极光', swatch: 'linear-gradient(135deg,#667eea,#764ba2,#f093fb,#4facfe)' }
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
  const [elapsed, setElapsed] = useState(0)
  const startRef = useRef(0)
  useEffect(()=>{ if(!busy) return; const t=setInterval(()=>setElapsed(Math.floor((Date.now()-startRef.current)/1000)),500); return ()=>clearInterval(t) },[busy])
  const [approval, setApproval] = useState<Approval | null>(null)
  const [nightQueue, setNightQueue] = useState(false)
  const [onboardStep, setOnboardStep] = useState(() => localStorage.getItem('tuforge-onboarded') ? -1 : 0)
  const [theme, setTheme] = useState<string>(() => localStorage.getItem('tuforge-theme') || 'dark')
  useEffect(() => {
    const apply = (): void => {
      document.documentElement.dataset.theme = theme === 'system'
        ? (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
        : theme
    }
    apply(); localStorage.setItem('tuforge-theme', theme)
    const mq = window.matchMedia('(prefers-color-scheme: light)')
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [theme])
  const [queued, setQueued] = useState<string | null>(null)
  // 排队追问（借鉴 Codex/Claude Code）：任务运行中输入的消息先排队，当前轮结束自动发送
  const [followUps, setFollowUps] = useState<{id:string;sessionId:string;text:string}[]>([])
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const resetInputHeight = (): void => { if (inputRef.current) inputRef.current.style.height = 'auto' }
  const [search, setSearch] = useState('')
  const [files, setFiles] = useState<string[] | null>(null)
  const [atFiles, setAtFiles] = useState<string[]>([])
  const [planMode, setPlanMode] = useState(false)
  const [showMenu, setShowMenu] = useState(false)
  const [panel, setPanel] = useState<'terminal'|'git'|'preview'|null>(null)
  const [previewName, setPreviewName] = useState('')
  const [panelOut, setPanelOut] = useState('')
  const [termCmd, setTermCmd] = useState('')
  const [image, setImage] = useState<string | null>(null)
  const [models, setModels] = useState<string[]>([])
  const [fontSize, setFontSize] = useState(() => Number(localStorage.getItem('tuforge-font') ?? 15))
  useEffect(()=>{document.documentElement.style.setProperty('--chat-font', fontSize+'px');localStorage.setItem('tuforge-font',String(fontSize))},[fontSize])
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
        try{const k='tuforge-usage';const day=new Date().toISOString().slice(0,10);const rec=JSON.parse(localStorage.getItem(k)||'{}') as Record<string,number>;rec[day]=(rec[day]||0)+u.totalTokens;localStorage.setItem(k,JSON.stringify(rec))}catch{}
        setItems((prev) => [...prev, { kind: 'usage', text: `本次任务用量：${u.totalTokens} tokens · 耗时 ${Math.round((Date.now()-startRef.current)/1000)}s · 约 ¥${(u.totalTokens*2.8/1_000_000).toFixed(4)}（按 DeepSeek 价估算，夜间折扣另计）` }])
        setBusy(false)
      }
    })
  }, [])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
    localStorage.setItem('tuforge-sessions', JSON.stringify(sessions))
  }, [items, sessions])

  const send = async (override?: string): Promise<void> => {
    if (!input.trim() && !override) return
    if (busy && !override) {
      // 运行中不吞消息：排队，当前轮结束（usage/error/停止）后自动发送
      setFollowUps((prev) => [...prev, { id: crypto.randomUUID(), sessionId: activeId, text: input.trim() }])
      setInput(''); resetInputHeight()
      return
    }
    if (busy) return
    if (nightQueue && !override && !inDiscount()) {
      setQueued(input)
      setInput('')
      setItems((prev) => [...prev, { kind: 'usage', text: '🌙 已排队：22:00 夜间折扣时段自动发送（百炼 5 折 / 千帆 2 折）' }])
      return
    }
    const text = (planMode ? '【计划模式】先用 update_plan 列出完整计划并说明，只做只读调查，不要修改文件或执行写操作，等我确认后再执行。任务：' : '') + (override ?? input)
    setInput(''); resetInputHeight()
    setBusy(true); startRef.current=Date.now(); setElapsed(0)
    setItems((prev) => [...prev, { kind: 'user', text }])
    try {
      setSessions((prev) =>
        prev.map((x) =>
          x.id === activeId && x.title === '新会话' ? { ...x, title: text.slice(0, 24) } : x
        )
      )
      await window.tuforge.sendChat(activeId, text, image ?? undefined); setImage(null)
    } catch (err) {
      setItems((prev) => [...prev, { kind: 'error', text: err instanceof Error ? err.message : String(err) }])
      setBusy(false)
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey||e.metaKey) && e.key.toLowerCase()==='k') { e.preventDefault(); const id=crypto.randomUUID(); setSessions((prev)=>[{id,title:'新会话',items:[]},...prev]); setActiveId(id) }
      if ((e.ctrlKey||e.metaKey) && e.key===',') { e.preventDefault(); setShowSettings((v)=>!v) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  useEffect(() => {
    if (busy || !followUps.length || followUps[0].sessionId !== activeId) return
    const next = followUps[0]
    setFollowUps((prev) => prev.slice(1))
    void send(next.text)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy, followUps, activeId])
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
        <label className="search-box"><Search size={14}/><input placeholder="搜索会话" value={search} onChange={(e)=>setSearch(e.target.value)} /></label>
        <div className="side-label">对话</div>
        <div className="session-list">
          {[...sessions].sort((a,b)=>Number(b.pinned||false)-Number(a.pinned||false)).filter((x)=>x.title.includes(search)).map((x) => (
            <div
              key={x.id}
              className={`session-item ${x.id === activeId ? 'active' : ''}`}
              onClick={() => setActiveId(x.id)}
            >
              <button className="session-del" title={x.pinned?"取消置顶":"置顶"} onClick={(e)=>{e.stopPropagation();setSessions((prev)=>prev.map((y)=>y.id===x.id?{...y,pinned:!y.pinned}:y))}}>{x.pinned?<PinOff size={13}/>:<Pin size={13}/>}</button>
              <span className="session-title" title="双击重命名" onDoubleClick={(e)=>{e.stopPropagation();const t=prompt('会话名称',x.title);if(t)setSessions((prev)=>prev.map((y)=>y.id===x.id?{...y,title:t}:y))}}>{x.title}</span>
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
        </div>
        <div className="sidebar-info">
          <div className="meta"><FolderOpen size={13}/> {settings.workspace || '未选择工作区'}</div>
          {(()=>{try{const rec=JSON.parse(localStorage.getItem('tuforge-workspaces')||'[]') as string[];return rec.filter((w)=>w!==settings.workspace).slice(0,5).map((w)=>(<div key={w} className="file-item" title={w} onClick={async ()=>{const next={...settings,workspace:w};setSettings(next);await window.tuforge.saveSettings(next)}}>↪ {w.split(/[\\/]/).pop()}</div>))}catch{return null}})()}
          <div className="meta"><Cpu size={13}/> {settings.model}</div>
          <div className="meta">上下文约 {Math.min(100,Math.round(items.reduce((a,x)=>a+x.text.length,0)/2/600))}%</div>
          <div className="ctx-bar"><span style={{width:Math.min(100,Math.round(items.reduce((a,x)=>a+x.text.length,0)/2/600))+'%'}} /></div>
        </div>
        <div className="sidebar-foot">
          <button className="foot-btn" onClick={() => setShowSettings(!showSettings)}><Settings size={16}/> 设置</button>
          <button className="foot-btn icon-only" title="切换白天/夜间" onClick={() => setTheme(theme==='dark'?'light':'dark')}>{theme==='light'?<Moon size={16}/>:<Sun size={16}/>}</button>
        </div>
      </aside>
      <main className="main">
        <header className="topbar">
          <span className="topbar-title">{sessions.find((x)=>x.id===activeId)?.title ?? 'TuForge'}</span>
          <span className="topbar-right"><button className="chip-btn" title="查看改动" onClick={async ()=>{setFiles(null);setPanel(panel==='git'?null:'git');setPanelOut(await window.tuforge.gitPanel())}}><GitBranch size={15}/></button></span>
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

            <span className="row">
              <button onClick={async ()=>{await window.tuforge.saveSettings(settings);const r=await window.tuforge.testConnection();if(r.ok){setModels(r.models??[]);alert(`连接成功，可用模型 ${r.models?.length??0} 个`)}else alert('连接失败：'+r.message)}}>测试连接</button>
              {models.length>0 && <select value={settings.model} onChange={(e)=>setSettings({...settings,model:e.target.value})}>{models.map((m)=>(<option key={m} value={m}>{m}</option>))}</select>}
            </span>
            <label>对话字号 {fontSize}px
              <input type="range" min={13} max={19} value={fontSize} onChange={(e)=>setFontSize(Number(e.target.value))} />
            </label>
            <label>外观主题
              <span className="theme-grid">
                {THEMES.map((t) => (
                  <button key={t.id} type="button" className={`theme-card ${theme===t.id?'selected':''}`} onClick={() => setTheme(t.id)}>
                    <span className="theme-swatch" style={{background:t.swatch}} />
                    {t.label}
                  </button>
                ))}
              </span>
            </label>
            {(()=>{try{const rec=JSON.parse(localStorage.getItem('tuforge-usage')||'{}') as Record<string,number>;const days=Object.entries(rec).sort().slice(-7);if(!days.length)return null;return <div className="meta">近 7 天用量：{days.map(([d,n])=>`${d.slice(5)} ${n.toLocaleString()}`).join(' · ')} tokens</div>}catch{return null}})()}
            <div className="meta">TuForge v0.3.6 · 开源桌面编程 Agent · MIT
              <button style={{marginLeft:10}} onClick={async ()=>{
                try{const r=await fetch('https://api.github.com/repos/antutu230201/tuforge/releases/latest');if(r.status===404){alert('暂无正式 Release，当前已是最新开发版');return}const d=await r.json() as {tag_name:string};alert('最新版本：'+d.tag_name)}catch{alert('检查更新失败，请看网络')}
              }}>检查更新</button>
            </div>
            <button className="primary" onClick={async () => {
              await window.tuforge.saveSettings(settings)
              try{if(settings.workspace){const rec=JSON.parse(localStorage.getItem('tuforge-workspaces')||'[]') as string[];localStorage.setItem('tuforge-workspaces',JSON.stringify([settings.workspace,...rec.filter((w)=>w!==settings.workspace)].slice(0,8)))}}catch{}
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
            <div key={i} className={`msg ${item.kind}`}>
            {item.kind==='tool' ? <details className="tool-details"><summary><Wrench size={13}/> {(()=>{const t=item.text.replace('🔧 ','');const m=t.match(/^(\w+)\s*(\{.*\})?$/s);if(!m)return t.slice(0,60);try{const a=JSON.parse(m[2]||'{}');const d=a.path||a.command||a.pattern||a.dir||'';return m[1]+(d?'  '+String(d).slice(0,50):'')}catch{return m[1]}})()}</summary><pre>{item.text}</pre></details> : item.kind==='assistant' ? <span className="md" dangerouslySetInnerHTML={{__html: marked.parse(item.text.replace(/▍$/,'')) as string}} /> : item.kind==='error' ? <>{item.text} <button onClick={()=>{const lastUser=[...items].reverse().find((x)=>x.kind==='user');if(lastUser)void send(lastUser.text)}}>重试</button></> : item.text}
            {item.kind==='assistant' && !item.text.endsWith('▍') ? <span className="msg-actions">
              <button title="复制" onClick={()=>navigator.clipboard.writeText(item.text)}><Copy size={13}/></button>
              <button title="重新回答" onClick={()=>{const lastUser=[...items].reverse().find((x)=>x.kind==='user');if(lastUser)void send(lastUser.text)}}><RotateCcw size={13}/></button>
            </span> : null}
            </div>
          ))}
          {busy && <div className="msg tool">思考中… {elapsed}s</div>}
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
        {panel && (
          <div className="file-panel">
            <div className="file-panel-head">{panel==='terminal'?'终端':panel==='preview'?('预览 '+previewName):'Git 改动'}<button onClick={()=>setPanel(null)}><X size={14}/></button></div>
            {panel==='terminal' && (
              <div className="row" style={{marginBottom:10}}>
                <input className="term-input" placeholder="在工作区执行命令，如 npm test" value={termCmd} onChange={(e)=>setTermCmd(e.target.value)}
                  onKeyDown={async (e)=>{if(e.key==='Enter'){setPanelOut('运行中…');setPanelOut(await window.tuforge.runTerminal(termCmd))}}} />
                <button onClick={async ()=>{setPanelOut('运行中…');setPanelOut(await window.tuforge.runTerminal(termCmd))}}>运行</button>
              </div>
            )}
            <pre className="panel-pre">{(panelOut || '（无输出）').split('\n').map((l,i)=>(<div key={i} className={l.startsWith('+')&&!l.startsWith('+++')?'diff-add':l.startsWith('-')&&!l.startsWith('---')?'diff-del':l.startsWith('@@')?'diff-hunk':''}>{l||' '}</div>))}</pre>
          </div>
        )}
        {files && (
          <div className="file-panel">
            <div className="file-panel-head">工作区文件（{files.length}）<button onClick={()=>setFiles(null)}><X size={14}/></button></div>
            {files.length===0 ? <div className="meta">未选择工作区或目录为空</div> : files.map((f)=>(<div key={f} className="file-item" onClick={async ()=>{ if(f.endsWith('/')){setInput((v)=>v+' @'+f);return} setPreviewName(f); setPanel('preview'); setPanelOut('加载中…'); setPanelOut(await window.tuforge.readFile(f)) }} title="点击预览，@ 引用请在输入框打 @">{f}</div>))}
          </div>
        )}
        {atFiles.length>0 && <div className="at-menu">{atFiles.map((f)=>(<div key={f} className="file-item" onClick={()=>{setInput((v)=>v.replace(/@[\w./-]*$/,'@'+f+' '));setAtFiles([])}}>@{f}</div>))}</div>}
        {followUps.filter((f)=>f.sessionId===activeId).length>0 && <div className="followup-queue">{followUps.filter((f)=>f.sessionId===activeId).map((f,i)=>(<span key={f.id} className="followup-chip" title={f.text}>排队 {i+1}：{f.text.slice(0,40)}<button title="取消这条排队" onClick={()=>setFollowUps((prev)=>prev.filter((x)=>x.id!==f.id))}><X size={12}/></button></span>))}</div>}
        <div className="composer-wrap"><div className="composer"
          onDragOver={(e)=>e.preventDefault()}
          onDrop={(e)=>{e.preventDefault();const f=e.dataTransfer.files[0];if(!f)return;if(f.type.startsWith('image/')){const r=new FileReader();r.onload=()=>setImage(String(r.result));r.readAsDataURL(f)}else setInput((v)=>v+' @'+f.name)}}>
          <textarea
            ref={inputRef}
            rows={1}
            value={input}
            placeholder={busy ? '任务运行中，输入可排队追问，结束后自动发送' : '描述任务，@ 引用文件，/ 查看命令'}
            onPaste={(e)=>{const f=[...e.clipboardData.files].find((x)=>x.type.startsWith('image/'));if(f){const r=new FileReader();r.onload=()=>setImage(String(r.result));r.readAsDataURL(f)}}}
            onChange={async (e) => { const v=e.target.value; setInput(v); e.target.style.height='auto'; e.target.style.height=Math.min(e.target.scrollHeight,200)+'px'; const m=v.match(/@([\w./-]*)$/); if(m){ const all=files ?? await window.tuforge.listFiles(); if(!files) setFiles(all); setAtFiles(all.filter((f)=>f.includes(m[1])).slice(0,8)) } else setAtFiles([]) }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.shiftKey) return
              e.preventDefault()
              if (input === '/clear') { setInput(''); window.tuforge.resetChat(activeId); setSessions((prev)=>prev.map((x)=>x.id===activeId?{...x,items:[]}:x)); return }
              if (input === '/plan') { setInput('先用 update_plan 列出计划，再逐步执行：'); return }
              if (input === '/test') { setInput('运行项目测试并修复失败的用例'); return }
              if (input === '/review') { setInput('审查当前 Git 改动，指出 bug、风险和可简化处，不要直接改'); return }
              if (input === '/doc') { setInput('给这个项目补 README：功能、安装、使用、架构'); return }
              if (input === '/commit') { setInput('看 Git 改动，写一条中文提交信息并提交'); return }
              send()
            }}
          />
          <span className="plus-wrap"><button className="icon-btn plus-btn" title="更多功能" onClick={()=>setShowMenu(!showMenu)}><Plus size={19}/></button>
          {showMenu && <span className="plus-menu">
            <button onClick={async ()=>{setShowMenu(false);setPanel(null);setFiles(files?null:await window.tuforge.listFiles())}}><FolderTree size={15}/> 工作区文件</button>
            <button onClick={async ()=>{setShowMenu(false);setFiles(null);setPanel('git');setPanelOut(await window.tuforge.gitPanel())}}><GitBranch size={15}/> Git 改动</button>
            <button onClick={()=>{setShowMenu(false);setFiles(null);setPanel('terminal')}}><Terminal size={15}/> 终端</button>
            <button onClick={async ()=>{setShowMenu(false);if(confirm('把文件回滚到最近一次检查点？'))alert(await window.tuforge.restoreCheckpoint())}}><RotateCcw size={15}/> 回滚检查点</button>
            <button onClick={()=>{setShowMenu(false);const md=items.map((x)=>`## ${x.kind}\n\n${x.text}`).join('\n\n');const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([md],{type:'text/markdown'}));a.download='tuforge-chat.md';a.click()}}><Download size={15}/> 导出对话</button>
          </span>}</span>
          <label className="icon-btn" title="添加图片附件">
            <Paperclip size={17}/>
            <input type="file" accept="image/*" hidden onChange={(e)=>{const f=e.target.files?.[0];if(!f)return;const r=new FileReader();r.onload=()=>setImage(String(r.result));r.readAsDataURL(f)}} />
          </label>
          <button className="icon-btn" title="语音输入" onClick={()=>{
            const SR = (window as unknown as {webkitSpeechRecognition?: new()=>{lang:string;onresult:(e:{results:ArrayLike<ArrayLike<{transcript:string}>>})=>void;start:()=>void}}).webkitSpeechRecognition
            if (!SR) { alert('当前环境不支持语音输入'); return }
            const rec = new SR(); rec.lang='zh-CN'
            rec.onresult = (e) => setInput((v)=>v+e.results[0][0].transcript)
            rec.start()
          }}><Mic size={17}/></button>
          {image && <span className="attach-chip"><img src={image} alt="附件预览" className="attach-thumb" /> <button onClick={()=>setImage(null)}><X size={12}/></button></span>}
          <button className={`toggle-pill ${planMode?'on':''}`} title="先出计划确认再执行" onClick={()=>setPlanMode(!planMode)}>计划模式</button>
          <button className={`toggle-pill ${nightQueue?'on':''}`} title="非折扣时段先排队，22:00 自动发送" onClick={()=>setNightQueue(!nightQueue)}><MoonStar size={13}/> 夜间排队</button>
          {queued && <button className="toggle-pill on" onClick={() => setQueued(null)}>取消排队</button>}
          <button className="toggle-pill" title="权限模式" onClick={async ()=>{const next={...settings,permissionMode:settings.permissionMode==='auto'?'ask':'auto'};setSettings(next);await window.tuforge.saveSettings(next)}}>{settings.permissionMode==='auto'?<><ShieldAlert size={13}/> 自动执行</>:<><ShieldCheck size={13}/> 逐个审批</>}</button>
          <select className="model-select" title="切换模型" value={settings.preset} onChange={async (e)=>{const pr=PRESET_OPTIONS.find((o)=>o.id===e.target.value)!;const next={...settings,preset:pr.id,baseUrl:pr.baseUrl||settings.baseUrl,model:pr.model||settings.model};setSettings(next);await window.tuforge.saveSettings(next)}}>{PRESET_OPTIONS.map((o)=><option key={o.id} value={o.id}>{o.label} · {o.model||settings.model}</option>)}</select>
          {busy && input.trim() && <button className="primary send-btn" title="排队发送（当前轮结束后自动发）" onClick={() => send()}><ArrowUp size={18}/></button>}
          {busy
            ? <button className="primary send-btn stop" title="停止生成" onClick={async ()=>{await window.tuforge.stopChat();setBusy(false)}}><Square size={15}/></button>
            : <button className="primary send-btn" onClick={() => send()}><ArrowUp size={18}/></button>}
        </div><div className="workspace-bar"><FolderTree size={13}/> {settings.workspace||'未选择工作区'}<span className="ws-sep">·</span>{settings.model}</div></div>
      </main>

      {onboardStep >= 0 && settings && (
        <div className="onboard-mask">
          <div className="onboard-card">
            <div className="onboard-logo"><span className="logo-mark">T</span></div>
            {onboardStep === 0 && (<>
              <h2>欢迎使用 TuForge</h2>
              <p className="onboard-desc">为国内开发者和 Token Plan 优化的桌面编程 Agent。它能自己看代码、改代码、跑测试，改之前先征得你同意。</p>
              <div className="onboard-feats">
                <div><Hammer size={16}/> 8 个工具：读文件、搜索、改代码、跑命令、看 git</div>
                <div><MoonStar size={16}/> 夜间折扣排队：22:00 自动发送，百炼 5 折 / 千帆 2 折</div>
                <div><Sparkles size={16}/> 模型中立：百炼、DeepSeek、OpenCode Go 随便切</div>
              </div>
            </>)}
            {onboardStep === 1 && (<>
              <h2>选择服务商</h2>
              <p className="onboard-desc">你平时用哪家的 Token Plan / API？之后随时能在设置里改。</p>
              <div className="onboard-options">
                {PRESET_OPTIONS.map((o) => (
                  <button key={o.id} className={`onboard-option ${settings.preset===o.id?'selected':''}`}
                    onClick={() => setSettings({ ...settings, preset: o.id, baseUrl: o.baseUrl || settings.baseUrl, model: o.model || settings.model })}>
                    {o.label}{settings.preset===o.id && <Check size={16}/>}
                  </button>
                ))}
              </div>
            </>)}
            {onboardStep === 2 && (<>
              <h2>填 API Key</h2>
              <p className="onboard-desc">Key 只存在你电脑本地，不会上传。已经在用 cc-switch 的话可以一键导入。</p>
              <label className="onboard-field"><KeyRound size={15}/>
                <input type="password" placeholder="sk-..." value={settings.apiKey} onChange={(e)=>setSettings({...settings,apiKey:e.target.value})} />
              </label>
              <label className="onboard-field"><Cpu size={15}/>
                <input placeholder="模型名" value={settings.model} onChange={(e)=>setSettings({...settings,model:e.target.value})} />
              </label>
              <button className="onboard-import" onClick={async () => {
                const got = await window.tuforge.importCcswitch()
                if (got) setSettings({ ...settings, preset:'custom', baseUrl: got.baseUrl||settings.baseUrl, apiKey: got.apiKey||settings.apiKey, model: got.model||settings.model })
                else alert('没找到 cc-switch / Claude Code / Codex 配置')
              }}>从 cc-switch 导入</button>
            </>)}
            {onboardStep === 3 && (<>
              <h2>选择工作区</h2>
              <p className="onboard-desc">Agent 只在这个目录里干活，不会乱动你其他文件。</p>
              <label className="onboard-field"><FolderOpen size={15}/>
                <input placeholder="项目目录路径" value={settings.workspace} onChange={(e)=>setSettings({...settings,workspace:e.target.value})} />
              </label>
              <button className="onboard-import" onClick={async () => {
                const dir = await window.tuforge.pickWorkspace()
                if (dir) setSettings({ ...settings, workspace: dir })
              }}>浏览选择…</button>
              <div className="theme-grid">
                {THEMES.map((t) => (
                  <button key={t.id} className={`theme-card ${theme===t.id?'selected':''}`} onClick={()=>setTheme(t.id)}>
                    <span className="theme-swatch" style={{background:t.swatch}} />{t.label}
                  </button>
                ))}
              </div>
            </>)}
            <div className="onboard-dots">{[0,1,2,3].map((i)=>(<span key={i} className={i===onboardStep?'dot active':'dot'}/>))}</div>
            <div className="onboard-actions">
              {onboardStep > 0
                ? <button onClick={()=>setOnboardStep(onboardStep-1)}><ChevronLeft size={16}/> 上一步</button>
                : <button onClick={()=>{localStorage.setItem('tuforge-onboarded','1');setOnboardStep(-1)}}>跳过</button>}
              {onboardStep < 3
                ? <button className="primary" onClick={()=>setOnboardStep(onboardStep+1)}>下一步 <ChevronRight size={16}/></button>
                : <button className="primary" onClick={async ()=>{await window.tuforge.saveSettings(settings);localStorage.setItem('tuforge-onboarded','1');setOnboardStep(-1)}}>开始使用</button>}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}