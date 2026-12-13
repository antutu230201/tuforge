// 设置页：模型、项目、工作树、外观、数据与关于。改了就存，不用点保存。
import { useEffect, useRef, useState } from 'react'
import {
  Brain, Check, CircleAlert, CloudUpload, FolderOpen, GitBranch, Keyboard, KeyRound, Palette, Server, Sparkles, Store, Wallet
} from 'lucide-react'
import type { MarketplaceItem, ReasoningEffort, Settings, SyncResult } from '../../shared/types'
import { api, errorMessage } from '../api'
import { PRESET_OPTIONS, effortOptionsFor, presetById, presetLabel } from '../presets'
import { THEMES, recentWorkspaces, rememberWorkspace, themeLabel, type Prefs } from '../prefs'
import { basename } from '../logic/format'
import { Dialog, DialogBody, Field, SectionTitle, Switch } from './ui'
import { MockNotice } from './MockNotice'
import { localizeKnownText, useI18n, type Language, type StringKey } from '../i18n'
import type { ExtensionInfo } from '../../agent/extensions'
import { CUSTOMIZABLE, comboOf, defaultKeys, effectiveKeys, formatKeys, shortcutConflict, shortcutsFor, type ShortcutAction } from '../logic/shortcuts'

type Tab = 'model' | 'project' | 'worktree' | 'appearance' | 'plugins' | 'sync' | 'shortcuts' | 'about'
type ToastLevel = 'info' | 'success' | 'error'

const TABS: Array<{ id: Tab; icon: React.JSX.Element }> = [
  { id: 'model', icon: <Server size={15} /> },
  { id: 'project', icon: <FolderOpen size={15} /> },
  { id: 'worktree', icon: <GitBranch size={15} /> },
  { id: 'appearance', icon: <Palette size={15} /> },
  { id: 'plugins', icon: <Store size={15} /> },
  { id: 'sync', icon: <CloudUpload size={15} /> },
  { id: 'shortcuts', icon: <Keyboard size={15} /> },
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
  const { lang, t } = useI18n()
  const [tab, setTab] = useState<Tab>(initialTab)
  const [keyDraft, setKeyDraft] = useState('')
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<{ ok: boolean; models?: string[]; message?: string } | null>(null)
  const [userData, setUserData] = useState('')
  /** 内容区是独立滚动的：换页签要回到顶部，不然会停在上一页的高度上 */
  const pageRef = useRef<HTMLDivElement>(null)
  const navRef = useRef<HTMLElement>(null)

  useEffect(() => { pageRef.current?.scrollTo({ top: 0 }) }, [tab])

  /** 上下方向键在页签之间移动，焦点跟着走（键盘用户不用 Tab 一个个跳） */
  const stepTab = (delta: number): void => {
    const index = TABS.findIndex((item) => item.id === tab)
    const next = TABS[(index + delta + TABS.length) % TABS.length]
    setTab(next.id)
    navRef.current?.querySelector<HTMLElement>(`[data-testid="settings-tab-${next.id}"]`)?.focus()
  }
  const onNavKey = (event: React.KeyboardEvent): void => {
    if (event.key === 'ArrowDown') { event.preventDefault(); stepTab(1) }
    else if (event.key === 'ArrowUp') { event.preventDefault(); stepTab(-1) }
    else if (event.key === 'Home') { event.preventDefault(); stepTab(-TABS.length + 1) }
  }

  const save = (patch: Partial<Settings>): void => {
    onSave(patch).catch((err: unknown) => onToast(errorMessage(err), 'error'))
  }

  useEffect(() => { api().userDataPath().then(setUserData).catch(() => setUserData('')) }, [])

  const saveKey = (): void => {
    const value = keyDraft.trim()
    setKeyDraft('')
    if (!value) return
    save({ apiKey: value })
    onToast(t('settings.keySaved'), 'success')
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
        onToast(t('common.importNotFound'), 'error')
        return
      }
      await onSave({ preset: 'custom', baseUrl: got.baseUrl || settings.baseUrl, apiKey: got.apiKey || settings.apiKey, model: got.model || settings.model })
      onToast(t('common.importedFrom', { source: basename(got.source) }), 'success')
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
      onToast(result.added ? t('common.costButlerAdded') : t('common.costButlerAlready'), 'success')
    } catch (err) {
      onToast(errorMessage(err), 'error')
    }
  }

  const preset = presetById(settings.preset)
  const isMock = settings.preset === 'mock'

  return (
    <Dialog title={t('settings.title')} onClose={onClose} width={760} subtitle={t('settings.subtitle')}>
      <DialogBody className="settings">
        <nav className="settings-nav" aria-label={t('settings.navLabel')} role="tablist" aria-orientation="vertical" ref={navRef} onKeyDown={onNavKey}>
          {TABS.map((item) => (
            <button key={item.id} type="button" role="tab" id={`settings-tab-${item.id}`} aria-controls={`settings-panel-${item.id}`}
              className={`settings-tab ${tab === item.id ? 'settings-tab-on' : ''}`} data-testid={`settings-tab-${item.id}`}
              aria-selected={tab === item.id} tabIndex={tab === item.id ? 0 : -1} onClick={() => setTab(item.id)}>
              {item.icon}<span>{t(`settings.tab.${item.id}`)}</span>
            </button>
          ))}
        </nav>
        <div className="settings-page" data-testid={`settings-page-${tab}`} role="tabpanel" aria-labelledby={`settings-tab-${tab}`} ref={pageRef} tabIndex={-1}>
          {tab === 'model' && (
            <>
              <SectionTitle>{t('settings.providerTitle')}</SectionTitle>
              <Field label={t('common.provider')}>
                <select data-testid="settings-preset" value={settings.preset} onChange={(event) => {
                  const next = presetById(event.target.value)
                  save({ preset: next.id, baseUrl: next.baseUrl, model: next.model })
                  setTestResult(null)
                }}>
                  {PRESET_OPTIONS.map((option) => <option key={option.id} value={option.id}>{presetLabel(option, lang)}</option>)}
                </select>
              </Field>
              {isMock && (
                <>
                  <MockNotice />
                  {/* 离线演示这个页签里本来没有填 Key 的入口，提示却说"填入 API Key 后即可"：
                      给一条直接切到自定义服务商的路，不用先回上面去挑下拉 */}
                  <div className="settings-actions">
                    <button type="button" className="btn btn-primary" data-testid="settings-to-custom" onClick={() => {
                      const next = presetById('custom')
                      save({ preset: next.id, baseUrl: next.baseUrl || settings.baseUrl, model: next.model || settings.model })
                      setTestResult(null)
                    }}>
                      {t('settings.switchToCustom')}
                    </button>
                    <span className="settings-note">{t('settings.switchToCustomHint')}</span>
                  </div>
                  <button type="button" className="btn btn-ghost settings-import" onClick={() => { void importExisting() }}>
                    {t('settings.importConfig')}
                  </button>
                </>
              )}
              {!isMock && (
                <>
                  <Field label={t('settings.baseUrl')} hint={t('settings.baseUrlHint')}>
                    <input data-testid="settings-base-url" defaultValue={settings.baseUrl} key={`url-${settings.baseUrl}`}
                      onBlur={(event) => { const value = event.target.value.trim(); if (value !== settings.baseUrl) save({ baseUrl: value }) }} />
                  </Field>
                  <Field label="API Key" hint={settings.apiKey ? t('settings.keyHintConfigured') : t('settings.keyHintEmpty')}>
                    <span className="field-inline">
                      <KeyRound size={14} className="field-icon" />
                      <input type="password" data-testid="settings-api-key" value={keyDraft} autoComplete="off"
                        placeholder={settings.apiKey ? t('settings.keyPlaceholderConfigured', { key: settings.apiKey }) : 'sk-...'} onChange={(event) => setKeyDraft(event.target.value)}
                        onBlur={saveKey} onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur() }} />
                    </span>
                  </Field>
                  <Field label={t('common.model')}>
                    <span className="field-inline">
                      <input data-testid="settings-model" defaultValue={settings.model} key={`model-${settings.model}`} list="tuforge-model-list"
                        placeholder={t('common.modelName')} onBlur={(event) => { const value = event.target.value.trim(); if (value && value !== settings.model) save({ model: value }) }} />
                      <button type="button" className="btn" data-testid="test-connection" disabled={testing} onClick={() => { void test() }}>
                        {testing ? t('settings.testing') : t('settings.testConnection')}
                      </button>
                    </span>
                  </Field>
                  <datalist id="tuforge-model-list">
                    {(testResult?.models ?? []).map((model) => <option key={model} value={model} />)}
                  </datalist>
                  {testResult && (
                    <div className={`test-result ${testResult.ok ? 'test-result-ok' : 'test-result-bad'}`} data-testid="test-result" role="status">
                      {testResult.ok
                        ? <>{t('settings.testOk', { count: testResult.models?.length ?? 0 })}{(testResult.models?.length ?? 0) > 0 && t('settings.testOkPick')}</>
                        : <>{t('settings.testFailed', { message: testResult.message ?? '' })}</>}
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
                  <SectionTitle>{t('common.reasoningEffort')}</SectionTitle>
                  <div className="effort-list" role="radiogroup" aria-label={t('common.reasoningEffort')}>
                    {effortOptionsFor(lang).map((option) => {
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
                  <SectionTitle>{t('settings.voiceTitle')}</SectionTitle>
                  <Field label={t('settings.voiceModel')} hint={t('settings.voiceModelHint')}>
                    <input data-testid="settings-voice-model" defaultValue={settings.voiceModel ?? ''} key={`voice-${settings.voiceModel ?? ''}`}
                      placeholder="whisper-1" onBlur={(event) => save({ voiceModel: event.target.value.trim() })} />
                  </Field>
                  <button type="button" className="btn btn-ghost settings-import" onClick={() => { void importExisting() }}>
                    {t('settings.importConfig')}
                  </button>
                </>
              )}
            </>
          )}

          {tab === 'project' && (
            <>
              <SectionTitle>{t('settings.projectFolder')}</SectionTitle>
              <Field label={t('settings.workspace')} hint={t('settings.workspaceHint')}>
                <span className="field-inline">
                  <input data-testid="settings-workspace" defaultValue={settings.workspace} key={`ws-${settings.workspace}`} placeholder={t('settings.workspacePlaceholder')}
                    onBlur={(event) => { const value = event.target.value.trim(); if (value !== settings.workspace) { rememberWorkspace(value); save({ workspace: value }) } }} />
                  <button type="button" className="btn" data-testid="settings-pick-workspace" onClick={() => { void pickWorkspace() }}>{t('settings.choose')}</button>
                </span>
              </Field>
              {recentWorkspaces(settings.workspace).length > 0 && (
                <>
                  <SectionTitle>{t('settings.recent')}</SectionTitle>
                  <div className="recent-list">
                    {recentWorkspaces(settings.workspace).map((dir) => (
                      <button key={dir} type="button" className="recent-item" title={dir} onClick={() => { rememberWorkspace(dir); save({ workspace: dir }) }}>
                        <FolderOpen size={14} /><span>{basename(dir)}</span><span className="recent-path">{dir}</span>
                      </button>
                    ))}
                  </div>
                </>
              )}
              <SectionTitle>{t('settings.permissions')}</SectionTitle>
              <Field label={t('composer.autoRun')} row hint={t('settings.autoRunHint')}>
                <Switch checked={settings.permissionMode !== 'ask'} label={t('composer.autoRun')} onChange={(next) => save({ permissionMode: next ? 'auto' : 'ask' })} />
              </Field>
              <p className="settings-note">{t('settings.currentPermission', { mode: settings.permissionMode === 'ask' ? t('composer.askEach') : t('composer.autoRun') })}</p>
            </>
          )}

          {tab === 'worktree' && (
            <>
              <p className="settings-note settings-lead">
                {t('settings.worktreeLead')}
              </p>
              <SectionTitle>{t('settings.init')}</SectionTitle>
              <Field label={t('settings.worktreeSetup')} hint={t('settings.worktreeSetupHint')}>
                <input data-testid="settings-worktree-setup" defaultValue={settings.worktreeSetup ?? ''} key={`setup-${settings.worktreeSetup ?? ''}`}
                  placeholder="npm install" onBlur={(event) => save({ worktreeSetup: event.target.value.trim() })} />
              </Field>
              <Field label={t('settings.carryChanges')} row hint={t('settings.carryChangesHint')}>
                <Switch checked={Boolean(settings.worktreeCarryChanges)} label={t('settings.carryChanges')} onChange={(next) => save({ worktreeCarryChanges: next })} />
              </Field>
              <SectionTitle>{t('settings.cleanup')}</SectionTitle>
              <p className="settings-note">{t('settings.cleanupNote')}</p>
            </>
          )}

          {tab === 'appearance' && (
            <>
              <SectionTitle>{t('appearance.theme')}</SectionTitle>
              <div className="theme-grid" role="radiogroup" aria-label={t('appearance.theme')}>
                {THEMES.map((item) => (
                  <button key={item.id} type="button" role="radio" aria-checked={prefs.theme === item.id}
                    className={`theme-card ${prefs.theme === item.id ? 'theme-card-on' : ''}`} data-testid={`theme-${item.id}`}
                    onClick={() => onUpdatePrefs({ theme: item.id })}>
                    <span className="theme-swatch" style={{ background: item.swatch }} />
                    {themeLabel(item, lang)}
                    {prefs.theme === item.id && <Check size={13} className="theme-check" />}
                  </button>
                ))}
              </div>
              <SectionTitle>{t('appearance.language')}</SectionTitle>
              <div className="segmented" role="radiogroup" aria-label={t('appearance.language')}>
                {(['zh', 'en'] as Language[]).map((lang) => (
                  <button key={lang} type="button" role="radio" aria-checked={prefs.language === lang} data-testid={`language-${lang}`}
                    className={`segment ${prefs.language === lang ? 'segment-on' : ''}`} onClick={() => onUpdatePrefs({ language: lang })}>
                    {lang === 'zh' ? '简体中文' : 'English'}
                  </button>
                ))}
              </div>
              <p className="settings-note">{t('appearance.languageHint')}</p>
              <SectionTitle right={<span className="section-title-aside">{prefs.fontSize}px</span>}>{t('appearance.fontSize')}</SectionTitle>
              <input type="range" min={13} max={19} step={1} value={prefs.fontSize} aria-label={t('appearance.fontSize')} data-testid="font-size"
                onChange={(event) => onUpdatePrefs({ fontSize: Number(event.target.value) })} />
              <SectionTitle>{t('appearance.defaultEnv')}</SectionTitle>
              <p className="settings-note">{t('appearance.defaultEnvNote')}</p>
              <div className="segmented" role="radiogroup" aria-label={t('appearance.defaultEnvLabel')}>
                {(['local', 'worktree'] as const).map((mode) => (
                  <button key={mode} type="button" role="radio" aria-checked={prefs.isolation === mode}
                    className={`segment ${prefs.isolation === mode ? 'segment-on' : ''}`} onClick={() => onUpdatePrefs({ isolation: mode })}>
                    {mode === 'local' ? t('common.local') : t('common.worktree')}
                  </button>
                ))}
              </div>
            </>
          )}

          {tab === 'plugins' && <Marketplace workspace={settings.workspace} onToast={onToast} />}

          {tab === 'sync' && (
            <GistSync settings={settings} prefs={prefs} onSave={onSave} onUpdatePrefs={onUpdatePrefs} onToast={onToast} />
          )}

          {tab === 'shortcuts' && <ShortcutsSettings prefs={prefs} onUpdatePrefs={onUpdatePrefs} onToast={onToast} />}
          {tab === 'about' && (
            <>
              <SectionTitle>{t('common.costButler')}</SectionTitle>
              <p className="settings-note settings-lead">
                {t('settings.costButlerBody')}
              </p>
              <button type="button" className="btn" data-testid="install-cost-mcp" onClick={() => { void installCostMcp() }}>
                <Wallet size={14} />{t('common.costButlerToMcp')}
              </button>
              <SectionTitle>{t('settings.data')}</SectionTitle>
              <Field label={t('settings.userDataDir')} hint={t('settings.userDataHint')}>
                <span className="field-inline">
                  <input readOnly value={userData} data-testid="user-data-path" />
                  <button type="button" className="btn" disabled={!userData} onClick={() => { api().revealPath(userData).catch((err: unknown) => onToast(errorMessage(err), 'error')) }}>
                    {t('common.open')}
                  </button>
                </span>
              </Field>
              <SectionTitle>{t('settings.about')}</SectionTitle>
              <p className="settings-note">
                {t('settings.aboutLine')}<br />
                {t('settings.projectUrl')}<button type="button" className="link-btn" onClick={() => { void api().openExternal('https://github.com/antutu230201/tuforge') }}>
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


/** 插件市场（本地精选清单）：一键装到 ~/.tuforge，可卸载；装卸后下面清单跟着刷新 */
function Marketplace({ workspace, onToast }: {
  workspace: string
  onToast: (message: string, level?: ToastLevel) => void
}): React.JSX.Element {
  const { t } = useI18n()
  const [items, setItems] = useState<MarketplaceItem[] | null>(null)
  const [busy, setBusy] = useState('')
  const [refreshKey, setRefreshKey] = useState(0)
  useEffect(() => { api().listMarketplace().then(setItems).catch(() => setItems([])) }, [])

  const toggle = async (item: MarketplaceItem): Promise<void> => {
    setBusy(item.id)
    try {
      setItems(item.installed ? await api().uninstallMarketplace(item.id) : await api().installMarketplace(item.id))
      setRefreshKey((key) => key + 1)
      onToast(t(item.installed ? 'market.uninstalledToast' : 'market.installedToast', { name: t(`market.${item.id}.title` as StringKey) }), 'success')
    } catch (err) {
      onToast(errorMessage(err), 'error')
    } finally {
      setBusy('')
    }
  }

  return (
    <>
      <SectionTitle>{t('market.title')}</SectionTitle>
      <p className="settings-note settings-lead">{t('market.lead')}</p>
      <div className="market-list" data-testid="marketplace-list">
        {items === null && <p className="settings-note">{t('common.loading')}</p>}
        {items?.map((item) => (
          <div key={item.id} className="market-item" data-testid={`market-item-${item.id}`}>
            <div className="market-main">
              <span className="market-name">
                {t(`market.${item.id}.title` as StringKey)}
                <span className="market-kind">{item.kind === 'mcp' ? t('market.kindMcp') : t('market.kindSkill')}</span>
                {item.installed && <span className="market-installed"><Check size={12} />{t('market.installed')}</span>}
              </span>
              <span className="market-desc">{t(`market.${item.id}.desc` as StringKey)}</span>
            </div>
            <button type="button" className={`btn ${item.installed ? 'btn-ghost btn-danger-text' : 'btn-primary'}`}
              data-testid={`market-${item.installed ? 'uninstall' : 'install'}-${item.id}`}
              disabled={busy === item.id} onClick={() => { void toggle(item) }}>
              {busy === item.id ? t('market.installing') : item.installed ? t('market.uninstall') : t('market.install')}
            </button>
          </div>
        ))}
      </div>
      <SectionTitle>{t('settings.extensionsTitle')}</SectionTitle>
      <ExtensionsList workspace={workspace} refreshKey={refreshKey} />
    </>
  )
}

/**
 * 云端同步（GitHub Gist）：Token 输入框和 API Key 一样，界面只看到打码；
 * 推送/拉取都走主进程，冲突时在这里让用户确认后再强行覆盖。
 */
function GistSync({ settings, prefs, onSave, onUpdatePrefs, onToast }: {
  settings: Settings
  prefs: Prefs
  onSave: (patch: Partial<Settings>) => Promise<Settings>
  onUpdatePrefs: (patch: Partial<Prefs>) => void
  onToast: (message: string, level?: ToastLevel) => void
}): React.JSX.Element {
  const { lang, t } = useI18n()
  const [tokenDraft, setTokenDraft] = useState('')
  const [busy, setBusy] = useState<'push' | 'pull' | ''>('')
  const [conflict, setConflict] = useState<{ direction: 'push' | 'pull'; remoteUpdatedAt: number } | null>(null)
  const hasToken = Boolean(settings.githubToken)

  const saveToken = (): void => {
    const value = tokenDraft.trim()
    setTokenDraft('')
    if (!value) return
    onSave({ githubToken: value })
      .then(() => onToast(t('sync.tokenSaved'), 'success'))
      .catch((err: unknown) => onToast(errorMessage(err), 'error'))
  }

  const report = (result: SyncResult): boolean => {
    if (result.status === 'error') {
      onToast(t(`sync.err.${result.code}` as StringKey, { status: result.httpStatus ?? '' }), 'error')
      return false
    }
    return true
  }

  const push = async (force = false): Promise<void> => {
    setBusy('push')
    try {
      const result = await api().syncPush(
        { theme: prefs.theme, language: prefs.language, fontSize: prefs.fontSize, isolation: prefs.isolation }, force)
      if (result.status === 'conflict') { setConflict({ direction: 'push', remoteUpdatedAt: result.remoteUpdatedAt }); return }
      if (!report(result)) return
      setConflict(null)
      await onSave({}) // 刷新界面上的 Gist ID 和上次同步时间
      onToast(t('sync.pushed'), 'success')
    } catch (err) {
      onToast(errorMessage(err), 'error')
    } finally {
      setBusy('')
    }
  }

  const pull = async (force = false): Promise<void> => {
    setBusy('pull')
    try {
      const result = await api().syncPull(force)
      if (result.status === 'conflict') { setConflict({ direction: 'pull', remoteUpdatedAt: result.remoteUpdatedAt }); return }
      if (!report(result) || result.status !== 'ok' || !result.payload) return
      const remote = result.payload
      // 只应用白名单字段；把本机改动时间对齐到远端，免得下次拉取误报冲突
      await onSave({
        ...remote.settings,
        reasoningEffort: (remote.settings.reasoningEffort ?? '') as ReasoningEffort | '',
        gistId: result.gistId,
        syncBaseUpdatedAt: result.updatedAt,
        settingsUpdatedAt: result.updatedAt
      })
      const nextPrefs: Partial<Prefs> = {}
      if (remote.prefs.theme && THEMES.some((item) => item.id === remote.prefs.theme)) nextPrefs.theme = remote.prefs.theme
      if (remote.prefs.language === 'zh' || remote.prefs.language === 'en') nextPrefs.language = remote.prefs.language
      if (typeof remote.prefs.fontSize === 'number' && remote.prefs.fontSize >= 13 && remote.prefs.fontSize <= 19) nextPrefs.fontSize = remote.prefs.fontSize
      if (remote.prefs.isolation === 'local' || remote.prefs.isolation === 'worktree') nextPrefs.isolation = remote.prefs.isolation
      onUpdatePrefs(nextPrefs)
      setConflict(null)
      onToast(t('sync.pulled'), 'success')
    } catch (err) {
      onToast(errorMessage(err), 'error')
    } finally {
      setBusy('')
    }
  }

  const clearToken = async (): Promise<void> => {
    try {
      await api().clearGithubToken()
      await onSave({})
      onToast(t('sync.tokenCleared'), 'success')
    } catch (err) {
      onToast(errorMessage(err), 'error')
    }
  }

  const timeText = (ms: number): string => new Date(ms).toLocaleString(lang === 'en' ? 'en-US' : 'zh-CN')

  return (
    <>
      <SectionTitle>{t('sync.title')}</SectionTitle>
      <p className="settings-note settings-lead">{t('sync.lead')}</p>
      <Field label={t('sync.token')} hint={t('sync.tokenHint')}>
        <span className="field-inline">
          <KeyRound size={14} className="field-icon" />
          <input type="password" data-testid="sync-token" value={tokenDraft} autoComplete="off"
            placeholder={hasToken ? t('sync.tokenConfigured', { key: settings.githubToken ?? '' }) : 'ghp_…'}
            onChange={(event) => setTokenDraft(event.target.value)} onBlur={saveToken}
            onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur() }} />
          {hasToken && (
            <button type="button" className="btn btn-ghost btn-danger-text" data-testid="sync-clear-token" onClick={() => { void clearToken() }}>
              {t('sync.clearToken')}
            </button>
          )}
        </span>
      </Field>
      <Field label={t('sync.gistId')} hint={t('sync.gistIdHint')}>
        <input data-testid="sync-gist-id" defaultValue={settings.gistId ?? ''} key={`gist-${settings.gistId ?? ''}`}
          placeholder={t('sync.gistIdPlaceholder')}
          onBlur={(event) => { const value = event.target.value.trim(); if (value !== (settings.gistId ?? '')) void onSave({ gistId: value }) }} />
      </Field>
      <div className="sync-actions">
        <button type="button" className="btn btn-primary" data-testid="sync-push" disabled={!hasToken || busy !== ''}
          onClick={() => { void push() }}>
          {busy === 'push' ? t('sync.working') : t('sync.push')}
        </button>
        <button type="button" className="btn" data-testid="sync-pull" disabled={!hasToken || busy !== ''}
          onClick={() => { void pull() }}>
          {busy === 'pull' ? t('sync.working') : t('sync.pull')}
        </button>
        <span className="settings-note" data-testid="sync-status">
          {!hasToken ? t('sync.needToken')
            : settings.syncBaseUpdatedAt ? t('sync.lastSync', { time: timeText(settings.syncBaseUpdatedAt) })
              : t('sync.neverSynced')}
        </span>
      </div>
      {conflict && (
        <div className="sync-conflict" data-testid="sync-conflict" role="alert">
          <CircleAlert size={15} />
          <span>{t(conflict.direction === 'push' ? 'sync.conflictPush' : 'sync.conflictPull', { time: timeText(conflict.remoteUpdatedAt) })}</span>
          <span className="sync-conflict-actions">
            <button type="button" className="btn btn-danger" data-testid="sync-force" disabled={busy !== ''}
              onClick={() => { void (conflict.direction === 'push' ? push(true) : pull(true)) }}>
              {t(conflict.direction === 'push' ? 'sync.forcePush' : 'sync.forcePull')}
            </button>
            <button type="button" className="btn btn-ghost" data-testid="sync-conflict-cancel" onClick={() => setConflict(null)}>
              {t('common.cancel')}
            </button>
          </span>
        </div>
      )}
    </>
  )
}

/** 当前工作区会加载的 Skills / MCP 清单，方便确认插件接上了没有 */
function ExtensionsList({ workspace, refreshKey = 0 }: { workspace: string; refreshKey?: number }): React.JSX.Element {
  const { lang, t } = useI18n()
  const [items, setItems] = useState<ExtensionInfo[] | null>(null)
  const load = (): void => { api().listExtensions().then(setItems).catch(() => setItems([])) }
  useEffect(load, [workspace, refreshKey])
  return (
    <div data-testid="extensions-list">
      <p className="settings-note settings-lead">
        {t('settings.extensionsLead')}
      </p>
      {items === null && <p className="settings-note">{t('common.loading')}</p>}
      {items?.length === 0 && <p className="settings-note" data-testid="extensions-empty">{t('settings.extensionsEmpty')}</p>}
      {items?.map((item) => (
        <div key={`${item.kind}-${item.name}-${item.source}`} className="extension-item" data-testid="extension-item">
          <span className={`status-dot ${item.enabled ? 'status-done' : 'status-blocked'}`} />
          <span className="extension-name">{item.kind === 'skill' ? 'Skill' : 'MCP'} · {localizeKnownText(lang, item.name)}</span>
          <span className="extension-detail" title={item.source}>{item.enabled ? t('settings.extensionEnabled') : t('settings.extensionDisabled')} · {localizeKnownText(lang, item.detail)}</span>
        </div>
      ))}
      <button type="button" className="btn btn-ghost" data-testid="extensions-refresh" onClick={load}>{t('settings.extensionsRefresh')}</button>
    </div>
  )
}

/** 看看 GitHub 上有没有新的 Release。网络不通就直说，不打扰 */
function UpdateCheck(): React.JSX.Element {
  const { t } = useI18n()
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
      <span className="settings-note">{t('settings.currentVersion', { version: current })}{state === 'update' && t('settings.latestVersion', { version })}</span>
      {state === 'latest' && <span className="settings-note"><Check size={13} /> {t('settings.upToDate')}</span>}
      {state === 'failed' && <span className="settings-note"><CircleAlert size={13} /> {t('settings.updateFailed')}</span>}
      {state === 'update' && <button type="button" className="btn" onClick={() => { void api().openExternal('https://github.com/antutu230201/tuforge/releases/latest') }}>{t('settings.download')}</button>}
      <button type="button" className="btn btn-ghost" data-testid="check-update" disabled={state === 'checking'} onClick={() => { void check() }}>
        {state === 'checking' ? t('settings.checkingUpdate') : t('settings.checkUpdate')}
      </button>
    </div>
  )
}

/** 快捷键自定义：点修改后按组合键，冲突拒绝 */
function ShortcutsSettings({ prefs, onUpdatePrefs, onToast }: {
  prefs: Prefs
  onUpdatePrefs: (patch: Partial<Prefs>) => void
  onToast: (message: string, level?: ToastLevel) => void
}): React.JSX.Element {
  const { lang, t } = useI18n()
  const [capturing, setCapturing] = useState<ShortcutAction | null>(null)
  const defs = shortcutsFor(lang, prefs.shortcutOverrides)
  const labelOf = (action: ShortcutAction): string => defs.find((d) => d.action === action)?.label ?? action

  useEffect(() => {
    if (!capturing) return
    const onKey = (event: KeyboardEvent): void => {
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Escape') { setCapturing(null); return }
      const combo = comboOf(event)
      if (!combo) return
      if (!combo.startsWith('Ctrl')) { onToast(t('shortcuts.needModifier'), 'error'); return }
      const conflict = shortcutConflict(capturing, combo, prefs.shortcutOverrides)
      if (conflict) {
        onToast(t('shortcuts.conflict', { keys: formatKeys(combo), label: labelOf(conflict) }), 'error')
        setCapturing(null)
        return
      }
      const overrides = { ...prefs.shortcutOverrides }
      if (combo === defaultKeys(capturing)) delete overrides[capturing]
      else overrides[capturing] = combo
      onUpdatePrefs({ shortcutOverrides: overrides })
      setCapturing(null)
      onToast(t('shortcuts.saved'), 'success')
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [capturing, prefs.shortcutOverrides])

  return (
    <div data-testid="shortcuts-settings">
      <SectionTitle>{t('shortcuts.customTitle')}</SectionTitle>
      <p className="field-hint">{t('shortcuts.customHint')}</p>
      {CUSTOMIZABLE.map((action) => (
        <div key={action} className="shortcut-row" data-testid={`shortcut-row-${action}`}>
          <span className="shortcut-label">{labelOf(action)}</span>
          <kbd className="kbd">{formatKeys(effectiveKeys(action, prefs.shortcutOverrides))}</kbd>
          <button type="button" className="btn" data-testid={`shortcut-change-${action}`}
            onClick={() => setCapturing(action)}>
            {capturing === action ? t('shortcuts.pressKey') : t('shortcuts.change')}
          </button>
          {prefs.shortcutOverrides[action] && (
            <button type="button" className="btn btn-ghost" data-testid={`shortcut-reset-${action}`}
              onClick={() => {
                const overrides = { ...prefs.shortcutOverrides }
                delete overrides[action]
                onUpdatePrefs({ shortcutOverrides: overrides })
              }}>{t('shortcuts.reset')}</button>
          )}
        </div>
      ))}
      <button type="button" className="btn" data-testid="shortcut-reset-all"
        onClick={() => onUpdatePrefs({ shortcutOverrides: {} })}>{t('shortcuts.resetAll')}</button>
    </div>
  )
}
