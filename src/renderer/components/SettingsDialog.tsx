// 设置页：模型、项目、工作树、外观、数据与关于。改了就存，不用点保存。
import { useEffect, useState } from 'react'
import {
  Brain, Check, CircleAlert, FolderOpen, GitBranch, KeyRound, Palette, Server, Sparkles, Wallet
} from 'lucide-react'
import type { Settings } from '../../shared/types'
import { api, errorMessage } from '../api'
import { EFFORT_OPTIONS, PRESET_OPTIONS, presetById } from '../presets'
import { THEMES, recentWorkspaces, rememberWorkspace, type Prefs } from '../prefs'
import { basename } from '../logic/format'
import { Dialog, DialogBody, Field, SectionTitle, Switch } from './ui'
import { MockNotice } from './MockNotice'
import { t, type Language } from '../i18n'
import type { ExtensionInfo } from '../../agent/extensions'

type Tab = 'model' | 'project' | 'worktree' | 'appearance' | 'about'
type ToastLevel = 'info' | 'success' | 'error'

const TABS: Array<{ id: Tab; icon: React.JSX.Element }> = [
  { id: 'model', icon: <Server size={15} /> },
  { id: 'project', icon: <FolderOpen size={15} /> },
  { id: 'worktree', icon: <GitBranch size={15} /> },
  { id: 'appearance', icon: <Palette size={15} /> },
  { id: 'about', icon: <Sparkles size={15} /> }
]

export function SettingsDialog({ settings, prefs, onSave, onUpdatePrefs, onClose, onToast, initialTab = 'model' }: {
  settings: Settings
  prefs: Prefs
  onSave: (patch: Partial<Settings>) => Promise<Settings>
  onUpdatePrefs: (patch: Partial<Prefs>) => void
  onClose: () => void
  onToast: (message: string, level?: ToastLevel) => void
  initialTab?: Tab
}): React.JSX.Element {
  const [tab, setTab] = useState<Tab>(initialTab)
  const [keyDraft, setKeyDraft] = useState('')
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<{ ok: boolean; models?: string[]; message?: string } | null>(null)
  const [userData, setUserData] = useState('')

  const save = (patch: Partial<Settings>): void => {
    onSave(patch).catch((err: unknown) => onToast(errorMessage(err), 'error'))
  }

  useEffect(() => { api().userDataPath().then(setUserData).catch(() => setUserData('')) }, [])

  const saveKey = (): void => {
    const value = keyDraft.trim()
    setKeyDraft('')
    if (!value) return
    save({ apiKey: value })
    onToast('API Key 已保存（只存在这台电脑上）', 'success')
  }

  const test = async (): Promise<void> => {
    setTesting(true)
    setTestResult(null)
    try {
      setTestResult(await api().testConnection())
    } catch (err) {
      setTestResult({ ok: false, message: errorMessage(err) })
    } finally {
      setTesting(false)
    }
  }

  const importExisting = async (): Promise<void> => {
    try {
      const got = await api().importCcswitch()
      if (!got) {
        onToast('没找到 cc-switch / Claude Code / Codex 的配置', 'error')
        return
      }
      await onSave({ preset: 'custom', baseUrl: got.baseUrl || settings.baseUrl, apiKey: got.apiKey || settings.apiKey, model: got.model || settings.model })
      onToast(`已从 ${basename(got.source)} 导入`, 'success')
    } catch (err) {
      onToast(errorMessage(err), 'error')
    }
  }

  const pickWorkspace = async (): Promise<void> => {
    try {
      const dir = await api().pickWorkspace()
      if (dir) {
        rememberWorkspace(dir)
        await onSave({ workspace: dir })
      }
    } catch (err) {
      onToast(errorMessage(err), 'error')
    }
  }

  const installCostMcp = async (): Promise<void> => {
    try {
      const result = await api().installCostMcp()
      onToast(result.added ? '已把成本管家加到 MCP，新开的任务里 Agent 就能查账了' : '成本管家之前就已经加过了', 'success')
    } catch (err) {
      onToast(errorMessage(err), 'error')
    }
  }

  const preset = presetById(settings.preset)
  const isMock = settings.preset === 'mock'

  return (
    <Dialog title={t(prefs.language, 'settings.title')} onClose={onClose} width={760} subtitle="改动会立刻保存">
      <DialogBody className="settings">
        <nav className="settings-nav" aria-label="设置分类">
          {TABS.map((item) => (
            <button key={item.id} type="button" className={`settings-tab ${tab === item.id ? 'settings-tab-on' : ''}`} data-testid={`settings-tab-${item.id}`}
              aria-current={tab === item.id} onClick={() => setTab(item.id)}>
              {item.icon}<span>{t(prefs.language, `settings.tab.${item.id}`)}</span>
            </button>
          ))}
        </nav>
        <div className="settings-page" data-testid={`settings-page-${tab}`}>
          {tab === 'model' && (
            <>
              <SectionTitle>模型服务商</SectionTitle>
              <Field label="服务商">
                <select data-testid="settings-preset" value={settings.preset} onChange={(event) => {
                  const next = presetById(event.target.value)
                  save({ preset: next.id, baseUrl: next.baseUrl, model: next.model })
                  setTestResult(null)
                }}>
                  {PRESET_OPTIONS.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
                </select>
              </Field>
              {isMock && <MockNotice />}
              {!isMock && (
                <>
                  <Field label="接口地址" hint="OpenAI 兼容接口，一般以 /v1 结尾">
                    <input data-testid="settings-base-url" defaultValue={settings.baseUrl} key={`url-${settings.baseUrl}`}
                      onBlur={(event) => { const value = event.target.value.trim(); if (value !== settings.baseUrl) save({ baseUrl: value }) }} />
                  </Field>
                  <Field label="API Key" hint={settings.apiKey ? '已配置。输入新的 Key 可以更换；Key 只存在这台电脑上，不会上传。' : '还没填。Key 只存在这台电脑上，不会上传。'}>
                    <span className="field-inline">
                      <KeyRound size={14} className="field-icon" />
                      <input type="password" data-testid="settings-api-key" value={keyDraft} autoComplete="off"
                        placeholder={settings.apiKey ? `已配置（${settings.apiKey}），输入新的可以更换` : 'sk-...'} onChange={(event) => setKeyDraft(event.target.value)}
                        onBlur={saveKey} onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur() }} />
                    </span>
                  </Field>
                  <Field label="模型">
                    <span className="field-inline">
                      <input data-testid="settings-model" defaultValue={settings.model} key={`model-${settings.model}`} list="tuforge-model-list"
                        placeholder="模型名" onBlur={(event) => { const value = event.target.value.trim(); if (value && value !== settings.model) save({ model: value }) }} />
                      <button type="button" className="btn" data-testid="test-connection" disabled={testing} onClick={() => { void test() }}>
                        {testing ? '测试中…' : '测试连接'}
                      </button>
                    </span>
                  </Field>
                  <datalist id="tuforge-model-list">
                    {(testResult?.models ?? []).map((model) => <option key={model} value={model} />)}
                  </datalist>
                  {testResult && (
                    <div className={`test-result ${testResult.ok ? 'test-result-ok' : 'test-result-bad'}`} data-testid="test-result" role="status">
                      {testResult.ok
                        ? <>连接成功，可用模型 {testResult.models?.length ?? 0} 个{(testResult.models?.length ?? 0) > 0 && '，点模型名可以直接用：'}</>
                        : <>连接失败：{testResult.message}</>}
                    </div>
                  )}
                  {testResult?.ok && (testResult.models?.length ?? 0) > 0 && (
                    <div className="model-list" data-testid="model-list">
                      {testResult.models!.slice(0, 30).map((model) => (
                        <button key={model} type="button" className={`model-chip ${model === settings.model ? 'model-chip-on' : ''}`} onClick={() => save({ model })}>
                          {model === settings.model && <Check size={12} />}{model}
                        </button>
                      ))}
                    </div>
                  )}
                  <SectionTitle>推理强度</SectionTitle>
                  <div className="effort-list" role="radiogroup" aria-label="推理强度">
                    {EFFORT_OPTIONS.map((option) => {
                      const on = (settings.reasoningEffort ?? '') === option.value
                      return (
                        <button key={option.value || 'default'} type="button" role="radio" aria-checked={on}
                          className={`effort ${on ? 'effort-on' : ''}`} data-testid={`settings-effort-${option.value || 'default'}`}
                          title={option.hint} onClick={() => save({ reasoningEffort: option.value })}>
                          <span className="effort-label">{option.label}{option.value && <Brain size={12} />}</span>
                          <span className="effort-hint">{option.hint}</span>
                        </button>
                      )
                    })}
                  </div>
                  <SectionTitle>语音输入</SectionTitle>
                  <Field label="转写模型" hint="录音会发到当前服务商的 /audio/transcriptions 接口转成文字。服务商没这个接口时会明确报错；也可以用系统输入法的语音输入代替。">
                    <input data-testid="settings-voice-model" defaultValue={settings.voiceModel ?? ''} key={`voice-${settings.voiceModel ?? ''}`}
                      placeholder="whisper-1" onBlur={(event) => save({ voiceModel: event.target.value.trim() })} />
                  </Field>
                  <button type="button" className="btn btn-ghost settings-import" onClick={() => { void importExisting() }}>
                    从 cc-switch / Claude Code / Codex 导入配置
                  </button>
                </>
              )}
            </>
          )}

          {tab === 'project' && (
            <>
              <SectionTitle>项目文件夹</SectionTitle>
              <Field label="工作区" hint="Agent 只在这个目录里读文件、改文件、跑命令。新任务用它；已经跑过的任务继续用它们自己的目录。">
                <span className="field-inline">
                  <input data-testid="settings-workspace" defaultValue={settings.workspace} key={`ws-${settings.workspace}`} placeholder="还没选择项目文件夹"
                    onBlur={(event) => { const value = event.target.value.trim(); if (value !== settings.workspace) { rememberWorkspace(value); save({ workspace: value }) } }} />
                  <button type="button" className="btn" data-testid="settings-pick-workspace" onClick={() => { void pickWorkspace() }}>选择…</button>
                </span>
              </Field>
              {recentWorkspaces(settings.workspace).length > 0 && (
                <>
                  <SectionTitle>最近打开</SectionTitle>
                  <div className="recent-list">
                    {recentWorkspaces(settings.workspace).map((dir) => (
                      <button key={dir} type="button" className="recent-item" title={dir} onClick={() => { rememberWorkspace(dir); save({ workspace: dir }) }}>
                        <FolderOpen size={14} /><span>{basename(dir)}</span><span className="recent-path">{dir}</span>
                      </button>
                    ))}
                  </div>
                </>
              )}
              <SectionTitle>权限</SectionTitle>
              <Field label="自动执行" row hint="开着：改文件、跑命令不用逐个确认。关掉变成逐个审批：每个写操作都要你点允许（Enter 允许、Esc 拒绝）。">
                <Switch checked={settings.permissionMode !== 'ask'} label="自动执行" onChange={(next) => save({ permissionMode: next ? 'auto' : 'ask' })} />
              </Field>
              <p className="settings-note">当前：<b>{settings.permissionMode === 'ask' ? '逐个审批' : '自动执行'}</b>。输入框下面的按钮也能随时切换。</p>
            </>
          )}

          {tab === 'worktree' && (
            <>
              <p className="settings-note settings-lead">
                工作树隔离：每个任务在项目的一个独立副本（git worktree）和独立分支里进行，Agent 的改动不会碰到你正在写的代码。
                审完再合并回主分支。输入框下面选"工作树"就启用，只对 Git 仓库有效。
              </p>
              <SectionTitle>初始化</SectionTitle>
              <Field label="创建工作树后执行的命令" hint="新工作树里没有依赖。比如填 npm install，每次新建工作树时自动装依赖；留空不执行。">
                <input data-testid="settings-worktree-setup" defaultValue={settings.worktreeSetup ?? ''} key={`setup-${settings.worktreeSetup ?? ''}`}
                  placeholder="npm install" onBlur={(event) => save({ worktreeSetup: event.target.value.trim() })} />
              </Field>
              <Field label="带入未提交的改动" row hint="你手上有没提交的改动、又想让 Agent 在它的基础上工作时打开。已跟踪的改动用 git apply 带过去，没跟踪的文件直接复制。">
                <Switch checked={Boolean(settings.worktreeCarryChanges)} label="带入未提交的改动" onChange={(next) => save({ worktreeCarryChanges: next })} />
              </Field>
              <SectionTitle>清理</SectionTitle>
              <p className="settings-note">用完的工作树在 Review 面板里合并或清理（快捷键 Ctrl+Shift+G）。工作树都放在应用数据目录下，不会出现在你的项目里。</p>
            </>
          )}

          {tab === 'appearance' && (
            <>
              <SectionTitle>{t(prefs.language, 'appearance.theme')}</SectionTitle>
              <div className="theme-grid" role="radiogroup" aria-label="外观主题">
                {THEMES.map((item) => (
                  <button key={item.id} type="button" role="radio" aria-checked={prefs.theme === item.id}
                    className={`theme-card ${prefs.theme === item.id ? 'theme-card-on' : ''}`} data-testid={`theme-${item.id}`}
                    onClick={() => onUpdatePrefs({ theme: item.id })}>
                    <span className="theme-swatch" style={{ background: item.swatch }} />
                    {item.label}
                    {prefs.theme === item.id && <Check size={13} className="theme-check" />}
                  </button>
                ))}
              </div>
              <SectionTitle>{t(prefs.language, 'appearance.language')}</SectionTitle>
              <div className="segmented" role="radiogroup" aria-label="界面语言">
                {(['zh', 'en'] as Language[]).map((lang) => (
                  <button key={lang} type="button" role="radio" aria-checked={prefs.language === lang} data-testid={`language-${lang}`}
                    className={`segment ${prefs.language === lang ? 'segment-on' : ''}`} onClick={() => onUpdatePrefs({ language: lang })}>
                    {lang === 'zh' ? '简体中文' : 'English'}
                  </button>
                ))}
              </div>
              <p className="settings-note">{t(prefs.language, 'appearance.languageHint')}</p>
              <SectionTitle right={<span className="section-title-aside">{prefs.fontSize}px</span>}>{t(prefs.language, 'appearance.fontSize')}</SectionTitle>
              <input type="range" min={13} max={19} step={1} value={prefs.fontSize} aria-label="对话字号" data-testid="font-size"
                onChange={(event) => onUpdatePrefs({ fontSize: Number(event.target.value) })} />
              <SectionTitle>输入框默认工作环境</SectionTitle>
              <p className="settings-note">新任务默认选"本地"还是"工作树"。每个任务发出第一条消息前都能在输入框下面改。</p>
              <div className="segmented" role="radiogroup" aria-label="默认工作环境">
                {(['local', 'worktree'] as const).map((mode) => (
                  <button key={mode} type="button" role="radio" aria-checked={prefs.isolation === mode}
                    className={`segment ${prefs.isolation === mode ? 'segment-on' : ''}`} onClick={() => onUpdatePrefs({ isolation: mode })}>
                    {mode === 'local' ? '本地' : '工作树'}
                  </button>
                ))}
              </div>
            </>
          )}

          {tab === 'about' && (
            <>
              <SectionTitle>成本管家</SectionTitle>
              <p className="settings-note settings-lead">
                Agent 每跑一轮都会把用量和花费记进本地账本，按模型价格和夜间折扣时段计价。把成本管家加到 MCP 之后，
                对话里的 Agent 也能查账、设预算（比如问它"这周花了多少"）。
              </p>
              <button type="button" className="btn" data-testid="install-cost-mcp" onClick={() => { void installCostMcp() }}>
                <Wallet size={14} />把成本管家加到 MCP
              </button>
              <SectionTitle>插件与技能</SectionTitle>
              <ExtensionsList workspace={settings.workspace} />
              <SectionTitle>数据</SectionTitle>
              <Field label="应用数据目录" hint="设置、对话记录、成本账本、工作树都在这里。想备份或者彻底清空，关掉应用后处理这个目录。">
                <span className="field-inline">
                  <input readOnly value={userData} data-testid="user-data-path" />
                  <button type="button" className="btn" disabled={!userData} onClick={() => { api().revealPath(userData).catch((err: unknown) => onToast(errorMessage(err), 'error')) }}>
                    打开
                  </button>
                </span>
              </Field>
              <SectionTitle>关于</SectionTitle>
              <p className="settings-note">
                TuForge · 开源桌面编程 Agent · MIT 协议<br />
                项目地址：<button type="button" className="link-btn" onClick={() => { void api().openExternal('https://github.com/antutu230201/tuforge') }}>
                  github.com/antutu230201/tuforge
                </button>
              </p>
              <UpdateCheck />
            </>
          )}
        </div>
      </DialogBody>
    </Dialog>
  )
}


/** 当前工作区会加载的 Skills / MCP 清单，方便确认插件接上了没有 */
function ExtensionsList({ workspace }: { workspace: string }): React.JSX.Element {
  const [items, setItems] = useState<ExtensionInfo[] | null>(null)
  const load = (): void => { api().listExtensions().then(setItems).catch(() => setItems([])) }
  useEffect(load, [workspace])
  return (
    <div data-testid="extensions-list">
      <p className="settings-note settings-lead">
        Skills 放在项目的 .tuforge/skills/&lt;名字&gt;/SKILL.md；MCP 写在 ~/.tuforge/mcp.json 或项目的 .tuforge/mcp.json。
        下面是当前工作区实际会加载的（只读配置，MCP 在发消息时才连接）。
      </p>
      {items === null && <p className="settings-note">正在读取…</p>}
      {items?.length === 0 && <p className="settings-note" data-testid="extensions-empty">还没有 Skills 或 MCP。把成本管家加到 MCP 后这里会出现一条。</p>}
      {items?.map((item) => (
        <div key={`${item.kind}-${item.name}-${item.source}`} className="extension-item" data-testid="extension-item">
          <span className={`status-dot ${item.enabled ? 'status-done' : 'status-blocked'}`} />
          <span className="extension-name">{item.kind === 'skill' ? 'Skill' : 'MCP'} · {item.name}</span>
          <span className="extension-detail" title={item.source}>{item.enabled ? '已启用' : '未启用'} · {item.detail}</span>
        </div>
      ))}
      <button type="button" className="btn btn-ghost" data-testid="extensions-refresh" onClick={load}>刷新清单</button>
    </div>
  )
}

/** 看看 GitHub 上有没有新的 Release。网络不通就直说，不打扰 */
function UpdateCheck(): React.JSX.Element {
  const [state, setState] = useState<'idle' | 'checking' | 'latest' | 'update' | 'failed'>('idle')
  const [version, setVersion] = useState('')
  const [current, setCurrent] = useState('')
  useEffect(() => { api().appVersion().then(setCurrent).catch(() => setCurrent('')) }, [])
  const check = async (): Promise<void> => {
    setState('checking')
    try {
      const response = await fetch('https://api.github.com/repos/antutu230201/tuforge/releases/latest', { signal: AbortSignal.timeout(10_000) })
      if (response.status === 404) { setState('latest'); return }
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const data = await response.json() as { tag_name?: string }
      if (data.tag_name) { setVersion(data.tag_name); setState('update') } else setState('latest')
    } catch {
      setState('failed')
    }
  }
  return (
    <div className="update-check">
      <span className="settings-note">当前版本 v{current}{state === 'update' && `，最新 ${version}`}</span>
      {state === 'latest' && <span className="settings-note"><Check size={13} /> 已经是最新（或者还没有正式的 Release）</span>}
      {state === 'failed' && <span className="settings-note"><CircleAlert size={13} /> 检查更新失败，请看网络（或者代理）</span>}
      {state === 'update' && <button type="button" className="btn" onClick={() => { void api().openExternal('https://github.com/antutu230201/tuforge/releases/latest') }}>去下载</button>}
      <button type="button" className="btn btn-ghost" data-testid="check-update" disabled={state === 'checking'} onClick={() => { void check() }}>
        {state === 'checking' ? '检查中…' : '检查更新'}
      </button>
    </div>
  )
}
