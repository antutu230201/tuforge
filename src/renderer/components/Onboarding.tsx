// 第一次使用的引导：选服务商 → 填 Key → 选项目文件夹。随时可以跳过，之后都能在设置里改。
import { useState } from 'react'
import { Check, ChevronLeft, ChevronRight, FolderOpen, GitBranch, GitMerge, AppWindow, CalendarClock, KeyRound, Wallet, Hammer } from 'lucide-react'
import type { Settings } from '../../shared/types'
import { api, errorMessage } from '../api'
import { PRESET_OPTIONS, effortOptionsFor, presetLabel } from '../presets'
import { useI18n, type StringKey } from '../i18n'
import { THEMES, rememberWorkspace, themeLabel, type Prefs } from '../prefs'
import { basename } from '../logic/format'
import { MockNotice } from './MockNotice'
import { useEscape } from './ui'

type ToastLevel = 'info' | 'success' | 'error'

const HIGHLIGHTS: Array<{ icon: React.JSX.Element; textKey: StringKey }> = [
  { icon: <GitBranch size={16} />, textKey: 'onboarding.highlightWorktree' },
  { icon: <GitMerge size={16} />, textKey: 'onboarding.highlightReview' },
  { icon: <AppWindow size={16} />, textKey: 'onboarding.highlightBrowser' },
  { icon: <CalendarClock size={16} />, textKey: 'onboarding.highlightAutomations' },
  { icon: <Wallet size={16} />, textKey: 'onboarding.highlightCost' },
  { icon: <Hammer size={16} />, textKey: 'onboarding.highlightModels' }
]

export function Onboarding({ settings, prefs, onSave, onUpdatePrefs, onDone, onToast }: {
  settings: Settings
  prefs: Prefs
  onSave: (patch: Partial<Settings>) => Promise<Settings>
  onUpdatePrefs: (patch: Partial<Prefs>) => void
  onDone: () => void
  onToast: (message: string, level?: ToastLevel) => void
}): React.JSX.Element {
  const { lang, t } = useI18n()
  const [step, setStep] = useState(0)
  const [keyDraft, setKeyDraft] = useState('')
  const [modelDraft, setModelDraft] = useState(settings.model)
  const [workspaceDraft, setWorkspaceDraft] = useState(settings.workspace)
  const isMock = settings.preset === 'mock'

  const finish = (): void => {
    // 没选项目文件夹、也没用离线演示的，照样放进去：之后在设置里补也行
    void (async () => {
      const patch: Partial<Settings> = {}
      if (workspaceDraft.trim() && workspaceDraft.trim() !== settings.workspace) {
        rememberWorkspace(workspaceDraft.trim())
        patch.workspace = workspaceDraft.trim()
      }
      if (!isMock) {
        if (keyDraft.trim()) patch.apiKey = keyDraft.trim()
        if (modelDraft.trim() && modelDraft.trim() !== settings.model) patch.model = modelDraft.trim()
      }
      try {
        if (Object.keys(patch).length) await onSave(patch)
      } catch (err) {
        onToast(errorMessage(err), 'error')
      }
      onUpdatePrefs({ onboarded: true })
      onDone()
    })()
  }
  const skip = (): void => { onUpdatePrefs({ onboarded: true }); onDone() }
  useEscape(skip)

  const save = (patch: Partial<Settings>): void => { onSave(patch).catch((err: unknown) => onToast(errorMessage(err), 'error')) }

  const pickWorkspace = async (): Promise<void> => {
    try {
      const dir = await api().pickWorkspace()
      if (dir) setWorkspaceDraft(dir)
    } catch (err) {
      onToast(errorMessage(err), 'error')
    }
  }

  const importExisting = async (): Promise<void> => {
    try {
      const got = await api().importCcswitch()
      if (!got) { onToast(t('common.importNotFound'), 'error'); return }
      setKeyDraft(got.apiKey || keyDraft)
      setModelDraft(got.model || modelDraft)
      save({ preset: 'custom', baseUrl: got.baseUrl || settings.baseUrl })
      onToast(t('common.importedFrom', { source: basename(got.source) }), 'success')
    } catch (err) {
      onToast(errorMessage(err), 'error')
    }
  }

  const last = step === 3
  return (
    <div className="onboard-mask" data-testid="onboarding" data-step={step}>
      <div className="onboard-card" role="dialog" aria-modal="true" aria-label={t('onboarding.welcomeLabel')}>
        <div className="onboard-logo"><span className="logo-mark">T</span></div>

        {step === 0 && (
          <>
            <h2>{t('onboarding.welcome')}</h2>
            <p className="onboard-desc">{t('onboarding.welcomeDesc')}</p>
            <div className="onboard-feats">
              {HIGHLIGHTS.map((item) => <div key={item.textKey}>{item.icon}<span>{t(item.textKey)}</span></div>)}
            </div>
          </>
        )}

        {step === 1 && (
          <>
            <h2>{t('onboarding.chooseProvider')}</h2>
            <p className="onboard-desc">{t('onboarding.chooseProviderDesc')}</p>
            <div className="onboard-options" role="radiogroup" aria-label={t('common.provider')}>
              {PRESET_OPTIONS.map((option) => {
                const on = settings.preset === option.id
                return (
                  <button key={option.id} type="button" role="radio" aria-checked={on} className={`onboard-option ${on ? 'onboard-option-on' : ''}`}
                    data-testid={`onboard-preset-${option.id}`}
                    onClick={() => save({ preset: option.id, baseUrl: option.baseUrl, model: option.model })}>
                    {on && <Check size={14} />}{presetLabel(option, lang)}
                  </button>
                )
              })}
            </div>
          </>
        )}

        {step === 2 && (isMock ? (
          <>
            <h2>{t('onboarding.offlineDemo')}</h2>
            <MockNotice />
          </>
        ) : (
          <>
            <h2>{t('onboarding.fillKey')}</h2>
            <p className="onboard-desc">{t('onboarding.fillKeyDesc')}</p>
            <label className="onboard-field">
              <KeyRound size={15} />
              <input type="password" data-testid="onboard-api-key" autoComplete="off" placeholder="sk-..." value={keyDraft} onChange={(event) => setKeyDraft(event.target.value)} />
            </label>
            <label className="onboard-field">
              <input data-testid="onboard-model" placeholder={t('common.modelName')}  value={modelDraft} onChange={(event) => setModelDraft(event.target.value)} />
            </label>
            <button type="button" className="onboard-import" onClick={() => { void importExisting() }}>{t('onboarding.importCcswitch')}</button>
            <div className="onboard-effort">
              <span className="onboard-effort-label">{t('onboarding.effortLabel')}</span>
              <div className="segmented" role="radiogroup" aria-label={t('common.reasoningEffort')}>
                {effortOptionsFor(lang).map((option) => (
                  <button key={option.value || 'default'} type="button" role="radio" aria-checked={(settings.reasoningEffort ?? '') === option.value}
                    className={`segment ${((settings.reasoningEffort ?? '') === option.value) ? 'segment-on' : ''}`}
                    title={option.hint} onClick={() => save({ reasoningEffort: option.value })}>
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
          </>
        ))}

        {step === 3 && (
          <>
            <h2>{t('onboarding.chooseFolder')}</h2>
            <p className="onboard-desc">{t('onboarding.chooseFolderDesc')}</p>
            <label className="onboard-field">
              <FolderOpen size={15} />
              <input data-testid="onboard-workspace" placeholder={t('onboarding.folderPlaceholder')}  value={workspaceDraft} onChange={(event) => setWorkspaceDraft(event.target.value)} />
            </label>
            <button type="button" className="onboard-import" data-testid="onboard-pick-workspace" onClick={() => { void pickWorkspace() }}>{t('onboarding.browse')}</button>
            <div className="theme-grid" role="radiogroup" aria-label={t('appearance.theme')}>
              {THEMES.map((item) => (
                <button key={item.id} type="button" role="radio" aria-checked={prefs.theme === item.id}
                  className={`theme-card ${prefs.theme === item.id ? 'theme-card-on' : ''}`} onClick={() => onUpdatePrefs({ theme: item.id })}>
                  <span className="theme-swatch" style={{ background: item.swatch }} />
                  {themeLabel(item, lang)}
                </button>
              ))}
            </div>
          </>
        )}

        <div className="onboard-dots">{[0, 1, 2, 3].map((i) => <span key={i} className={`dot ${i === step ? 'dot-on' : ''}`} />)}</div>
        <div className="onboard-actions">
          {step > 0
            ? <button type="button" className="btn btn-ghost" data-testid="onboard-back" onClick={() => setStep(step - 1)}><ChevronLeft size={16} />{t('onboarding.back')}</button>
            : <button type="button" className="btn btn-ghost" data-testid="onboard-skip" onClick={skip}>{t('onboarding.skip')}</button>}
          {!last
            ? <button type="button" className="btn btn-primary" data-testid="onboard-next" onClick={() => setStep(step + 1)}>{t('onboarding.next')}<ChevronRight size={16} /></button>
            : <button type="button" className="btn btn-primary" data-testid="onboard-finish" onClick={finish}>{t('onboarding.start')}</button>}
        </div>
      </div>
    </div>
  )
}
