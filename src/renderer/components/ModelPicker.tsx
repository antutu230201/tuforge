// 模型选择器：服务商、模型名、推理强度档位。改了立刻保存。
import { useEffect, useRef, useState } from 'react'
import { Brain, Check, ChevronDown } from 'lucide-react'
import type { Settings } from '../../shared/types'
import { MOCK_PRESET, PRESET_OPTIONS, effortLabel, effortOptionsFor, presetById, presetLabel } from '../presets'
import { useI18n } from '../i18n'
import { errorMessage } from '../api'
import { Popover } from './ui'

type ToastLevel = 'info' | 'success' | 'error'

export function ModelPicker({ settings, onSave, onToast, align = 'right' }: {
  settings: Settings
  onSave: (patch: Partial<Settings>) => Promise<unknown> | unknown
  onToast: (message: string, level?: ToastLevel) => void
  /** 触发按钮的对齐方式 */
  align?: 'left' | 'right'
}): React.JSX.Element {
  const { lang, t } = useI18n()
  const [open, setOpen] = useState(false)
  // 触发按钮和菜单算一个整体：点按钮切换开关，点别的任何地方才收起
  const boundary = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // 快捷键 Ctrl+Shift+M 没法直接点到这里的按钮，由 App 广播一个事件过来
    const openMenu = (): void => setOpen(true)
    window.addEventListener('tuforge:open-model', openMenu)
    return () => window.removeEventListener('tuforge:open-model', openMenu)
  }, [])
  const preset = presetById(settings.preset)
  const save = (patch: Partial<Settings>): void => {
    Promise.resolve()
      .then(() => onSave(patch))
      .catch((err: unknown) => onToast(errorMessage(err), 'error'))
  }
  const pickPreset = (id: string): void => {
    const next = presetById(id)
    save({ preset: next.id, baseUrl: next.baseUrl, model: next.model })
  }
  const shownModel = settings.preset === MOCK_PRESET ? t('modelPicker.offlineDemo') : (settings.model || presetLabel(preset, lang))

  return (
    <div className="model-picker" ref={boundary}>
      <button
        type="button"
        className={`pill ${open ? 'pill-on' : ''}`}
        data-testid="model-picker"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        title={t('modelPicker.title')}
      >
        {settings.reasoningEffort && <Brain size={12} />}
        <span className="pill-text">{shownModel}</span>
        {settings.reasoningEffort && <span className="pill-tag">{effortLabel(settings.reasoningEffort, lang)}</span>}
        <ChevronDown size={12} />
      </button>
      {open && (
        <Popover onClose={() => setOpen(false)} up align={align} boundaryRef={boundary} className="model-menu">
          <div className="menu-heading">{t('common.provider')}</div>
          {PRESET_OPTIONS.map((option) => (
            <button
              key={option.id}
              type="button"
              role="menuitemradio"
              aria-checked={settings.preset === option.id}
              className={`menu-item ${settings.preset === option.id ? 'menu-item-selected' : ''}`}
              onClick={() => pickPreset(option.id)}
            >
              <span className="menu-icon menu-check">{settings.preset === option.id && <Check size={13} />}</span>
              <span className="menu-text">{presetLabel(option, lang)}</span>
              <span className="menu-hint">{option.model === MOCK_PRESET ? t('modelPicker.offline') : (option.model || t('modelPicker.custom'))}</span>
            </button>
          ))}
          <div className="menu-heading">{t('common.model')}</div>
          <input
            className="menu-input"
            data-testid="model-input"
            defaultValue={settings.preset === MOCK_PRESET ? '' : settings.model}
            key={`${settings.preset}-${settings.model}`}
            placeholder={settings.preset === MOCK_PRESET ? t('modelPicker.mockPlaceholder') : t('modelPicker.modelPlaceholder')}
            disabled={settings.preset === MOCK_PRESET}
            onBlur={(event) => {
              const model = event.target.value.trim()
              if (model && model !== settings.model) save({ model })
            }}
            onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur() }}
          />
          <div className="menu-heading">{t('common.reasoningEffort')}</div>
          <div className="segmented" role="radiogroup" aria-label={t('common.reasoningEffort')}>
            {effortOptionsFor(lang).map((option) => {
              const on = (settings.reasoningEffort ?? '') === option.value
              return (
                <button
                  key={option.value || 'default'}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  className={`segment ${on ? 'segment-on' : ''}`}
                  title={option.hint}
                  data-testid={`effort-${option.value || 'default'}`}
                  onClick={() => { if (!on) save({ reasoningEffort: option.value }) }}
                >
                  {option.label}
                </button>
              )
            })}
          </div>
          <div className="menu-note">{t('modelPicker.effortNote')}</div>
        </Popover>
      )}
    </div>
  )
}
