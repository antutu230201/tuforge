// 服务商预设。设置页、模型选择器、新手引导共用。
import type { ReasoningEffort } from '../shared/types'
import { t, type Language, type StringKey } from './i18n'

export interface PresetOption {
  id: string
  /** 名字的语言包键，界面显示用 presetLabel 按语言取 */
  labelKey: StringKey
  baseUrl: string
  model: string
}

export const MOCK_PRESET = 'mock'

export const PRESET_OPTIONS: PresetOption[] = [
  { id: 'bailian', labelKey: 'preset.bailian', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'deepseek-v4.1-flash-1017' },
  { id: 'deepseek', labelKey: 'preset.deepseek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { id: 'xfyun', labelKey: 'preset.xfyun', baseUrl: 'https://maas-api.cn-huabei-1.xf-yun.com/v2', model: 'spark-x2.6' },
  { id: 'tokenrhythm', labelKey: 'preset.tokenrhythm', baseUrl: 'https://tokenrhythm.studio/v1', model: 'xing4.1-preview' },
  { id: 'opencode-go', labelKey: 'preset.opencodeGo', baseUrl: 'https://opencode.ai/zen/go/v1', model: 'deepseek-v4.1-flash' },
  { id: 'modelscope', labelKey: 'preset.modelscope', baseUrl: 'https://api-inference.modelscope.cn/v1', model: 'deepseek-ai/DeepSeek-V4.1-Flash-1214' },
  { id: 'antdigital', labelKey: 'preset.antdigital', baseUrl: 'https://maas-api.antdigital.com/v1', model: 'deepseek-v4.1-flash-1214' },
  { id: MOCK_PRESET, labelKey: 'preset.mock', baseUrl: '', model: MOCK_PRESET },
  { id: 'custom', labelKey: 'preset.custom', baseUrl: '', model: '' }
]

/** 服务商在当前界面语言下的名字 */
export const presetLabel = (option: PresetOption, lang: Language = 'zh'): string => t(lang, option.labelKey)

export const presetById = (id: string): PresetOption => PRESET_OPTIONS.find((p) => p.id === id) ?? PRESET_OPTIONS[PRESET_OPTIONS.length - 1]

export interface EffortOption {
  value: ReasoningEffort | ''
  /** 已按当前语言翻译好的名字和说明（见 effortOptionsFor） */
  label: string
  hint: string
  labelKey: StringKey
  hintKey: StringKey
}

interface EffortSpec {
  value: ReasoningEffort | ''
  labelKey: StringKey
  hintKey: StringKey
}

/** 推理强度档位。留空 = 不发送这个参数，用服务商自己的默认值 */
const EFFORT_SPECS: EffortSpec[] = [
  { value: '', labelKey: 'effort.default', hintKey: 'effort.defaultHint' },
  { value: 'low', labelKey: 'effort.low', hintKey: 'effort.lowHint' },
  { value: 'medium', labelKey: 'effort.medium', hintKey: 'effort.mediumHint' },
  { value: 'high', labelKey: 'effort.high', hintKey: 'effort.highHint' }
]

/** 某个语言下的推理强度档位（label / hint 已翻译） */
export const effortOptionsFor = (lang: Language = 'zh'): EffortOption[] =>
  EFFORT_SPECS.map((option) => ({ ...option, label: t(lang, option.labelKey), hint: t(lang, option.hintKey) }))

export const EFFORT_OPTIONS: EffortOption[] = effortOptionsFor('zh')

export const effortLabel = (value: ReasoningEffort | '' | undefined, lang: Language = 'zh'): string => {
  const option = EFFORT_SPECS.find((o) => o.value === (value ?? ''))
  return option ? t(lang, option.labelKey) : t(lang, 'effort.default')
}
