// 第一次使用的引导：选服务商 → 填 Key → 选项目文件夹。随时可以跳过，之后都能在设置里改。
import { useState } from 'react'
import { Check, ChevronLeft, ChevronRight, FolderOpen, GitBranch, GitMerge, AppWindow, CalendarClock, KeyRound, Wallet, Hammer } from 'lucide-react'
import type { Settings } from '../../shared/types'
import { api, errorMessage } from '../api'
import { EFFORT_OPTIONS, PRESET_OPTIONS, presetById } from '../presets'
import { THEMES, rememberWorkspace, type Prefs } from '../prefs'
import { basename } from '../logic/format'
import { MockNotice } from './MockNotice'
import { useEscape } from './ui'

type ToastLevel = 'info' | 'success' | 'error'

const HIGHLIGHTS = [
  { icon: <GitBranch size={16} />, text: '工作树隔离：每个任务一个独立分支，Agent 的改动不碰你手上的代码' },
  { icon: <GitMerge size={16} />, text: 'Review 面板：逐行看改动，按块接受或放弃，看顺眼了再提交' },
  { icon: <AppWindow size={16} />, text: '内置浏览器和终端：开发服务器跑起来直接在旁边看' },
  { icon: <CalendarClock size={16} />, text: '定时任务：每天巡检、每周报告，到点自己跑' },
  { icon: <Wallet size={16} />, text: '成本管家：每轮用量和花费都记账，夜间折扣时段自动排队' },
  { icon: <Hammer size={16} />, text: '模型中立：百炼、DeepSeek、讯飞星辰随便切，也能离线试用' }
]

export function Onboarding({ settings, prefs, onSave, onUpdatePrefs, onDone, onToast }: {
  settings: Settings
  prefs: Prefs
  onSave: (patch: Partial<Settings>) => Promise<Settings>
  onUpdatePrefs: (patch: Partial<Prefs>) => void
  onDone: () => void
  onToast: (message: string, level?: ToastLevel) => void
}): React.JSX.Element {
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
      if (!got) { onToast('没找到 cc-switch / Claude Code / Codex 的配置', 'error'); return }
      setKeyDraft(got.apiKey || keyDraft)
      setModelDraft(got.model || modelDraft)
      save({ preset: 'custom', baseUrl: got.baseUrl || settings.baseUrl })
      onToast(`已从 ${basename(got.source)} 导入`, 'success')
    } catch (err) {
      onToast(errorMessage(err), 'error')
    }
  }

  const last = step === 3
  return (
    <div className="onboard-mask" data-testid="onboarding" data-step={step}>
      <div className="onboard-card" role="dialog" aria-modal="true" aria-label="欢迎使用 TuForge">
        <div className="onboard-logo"><span className="logo-mark">T</span></div>

        {step === 0 && (
          <>
            <h2>欢迎使用 TuForge</h2>
            <p className="onboard-desc">一个开源的桌面编程 Agent：它自己看代码、改代码、跑测试，改之前先让你过目。</p>
            <div className="onboard-feats">
              {HIGHLIGHTS.map((item) => <div key={item.text}>{item.icon}<span>{item.text}</span></div>)}
            </div>
          </>
        )}

        {step === 1 && (
          <>
            <h2>选择服务商</h2>
            <p className="onboard-desc">你平时用哪家的 API 或 Token Plan？只是想先看看的话，选"离线演示"。</p>
            <div className="onboard-options" role="radiogroup" aria-label="服务商">
              {PRESET_OPTIONS.map((option) => {
                const on = settings.preset === option.id
                return (
                  <button key={option.id} type="button" role="radio" aria-checked={on} className={`onboard-option ${on ? 'onboard-option-on' : ''}`}
                    data-testid={`onboard-preset-${option.id}`}
                    onClick={() => save({ preset: option.id, baseUrl: option.baseUrl, model: option.model })}>
                    {on && <Check size={14} />}{option.label}
                  </button>
                )
              })}
            </div>
          </>
        )}

        {step === 2 && (isMock ? (
          <>
            <h2>离线演示</h2>
            <MockNotice />
          </>
        ) : (
          <>
            <h2>填 API Key</h2>
            <p className="onboard-desc">Key 只存在你电脑本地，不会上传。已经在用 cc-switch 的话可以一键导入。</p>
            <label className="onboard-field">
              <KeyRound size={15} />
              <input type="password" data-testid="onboard-api-key" autoComplete="off" placeholder="sk-..." value={keyDraft} onChange={(event) => setKeyDraft(event.target.value)} />
            </label>
            <label className="onboard-field">
              <input data-testid="onboard-model" placeholder="模型名" value={modelDraft} onChange={(event) => setModelDraft(event.target.value)} />
            </label>
            <button type="button" className="onboard-import" onClick={() => { void importExisting() }}>从 cc-switch 导入</button>
            <div className="onboard-effort">
              <span className="onboard-effort-label">推理强度（之后随时能改）</span>
              <div className="segmented" role="radiogroup" aria-label="推理强度">
                {EFFORT_OPTIONS.map((option) => (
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
            <h2>选择项目文件夹</h2>
            <p className="onboard-desc">Agent 只在这个目录里干活，不会乱动你其它文件。</p>
            <label className="onboard-field">
              <FolderOpen size={15} />
              <input data-testid="onboard-workspace" placeholder="项目目录路径" value={workspaceDraft} onChange={(event) => setWorkspaceDraft(event.target.value)} />
            </label>
            <button type="button" className="onboard-import" data-testid="onboard-pick-workspace" onClick={() => { void pickWorkspace() }}>浏览选择…</button>
            <div className="theme-grid" role="radiogroup" aria-label="外观主题">
              {THEMES.map((item) => (
                <button key={item.id} type="button" role="radio" aria-checked={prefs.theme === item.id}
                  className={`theme-card ${prefs.theme === item.id ? 'theme-card-on' : ''}`} onClick={() => onUpdatePrefs({ theme: item.id })}>
                  <span className="theme-swatch" style={{ background: item.swatch }} />
                  {item.label}
                </button>
              ))}
            </div>
          </>
        )}

        <div className="onboard-dots">{[0, 1, 2, 3].map((i) => <span key={i} className={`dot ${i === step ? 'dot-on' : ''}`} />)}</div>
        <div className="onboard-actions">
          {step > 0
            ? <button type="button" className="btn btn-ghost" data-testid="onboard-back" onClick={() => setStep(step - 1)}><ChevronLeft size={16} />上一步</button>
            : <button type="button" className="btn btn-ghost" data-testid="onboard-skip" onClick={skip}>跳过</button>}
          {!last
            ? <button type="button" className="btn btn-primary" data-testid="onboard-next" onClick={() => setStep(step + 1)}>下一步<ChevronRight size={16} /></button>
            : <button type="button" className="btn btn-primary" data-testid="onboard-finish" onClick={finish}>开始使用</button>}
        </div>
      </div>
    </div>
  )
}
