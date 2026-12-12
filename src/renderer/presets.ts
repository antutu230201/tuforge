// 服务商预设。设置页、模型选择器、新手引导共用。
import type { ReasoningEffort } from '../shared/types'

export interface PresetOption {
  id: string
  label: string
  baseUrl: string
  model: string
}

export const MOCK_PRESET = 'mock'

export const PRESET_OPTIONS: PresetOption[] = [
  { id: 'bailian', label: '阿里云百炼', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'deepseek-v4.1-flash-1017' },
  { id: 'deepseek', label: 'DeepSeek 官方', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { id: 'xfyun', label: '讯飞星辰', baseUrl: 'https://maas-api.cn-huabei-1.xf-yun.com/v2', model: 'spark-x2.6' },
  { id: 'tokenrhythm', label: 'TokenRhythm', baseUrl: 'https://tokenrhythm.studio/v1', model: 'xing4.1-preview' },
  { id: 'opencode-go', label: 'OpenCode Go', baseUrl: 'https://opencode.ai/zen/go/v1', model: 'deepseek-v4.1-flash' },
  { id: MOCK_PRESET, label: '离线演示（无需 Key）', baseUrl: '', model: MOCK_PRESET },
  { id: 'custom', label: '自定义（OpenAI 兼容接口）', baseUrl: '', model: '' }
]

export const presetById = (id: string): PresetOption => PRESET_OPTIONS.find((p) => p.id === id) ?? PRESET_OPTIONS[PRESET_OPTIONS.length - 1]

export interface EffortOption {
  value: ReasoningEffort | ''
  label: string
  hint: string
}

/** 推理强度档位。留空 = 不发送这个参数，用服务商自己的默认值 */
export const EFFORT_OPTIONS: EffortOption[] = [
  { value: '', label: '默认', hint: '不发送推理强度参数，由服务商决定' },
  { value: 'low', label: '低', hint: '想得少、回得快，适合简单改动和问答' },
  { value: 'medium', label: '中', hint: '日常任务的平衡选择' },
  { value: 'high', label: '高', hint: '多想一会儿再动手，适合复杂重构和排查' }
]

export const effortLabel = (value: ReasoningEffort | '' | undefined): string =>
  EFFORT_OPTIONS.find((o) => o.value === (value ?? ''))?.label ?? '默认'
