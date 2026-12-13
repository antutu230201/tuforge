// 只跟这台电脑的界面有关的偏好：存在浏览器本地，不进应用数据目录
import { useCallback, useEffect, useState } from 'react'
import type { IsolationMode } from '../shared/types'
import { t, type Language, type StringKey } from './i18n'
import type { QuotaPlan } from './logic/quota'
import { defaultQuotaPlans } from './logic/quota'
import type { TaskTemplate } from './logic/templates'
import { sanitizeTemplates } from './logic/templates'
import type { ShortcutOverrides } from './logic/shortcuts'

export interface Prefs {
  /** 侧栏是否收起 */
  sidebarCollapsed: boolean
  /** 右侧面板的宽度（像素） */
  panelWidth: number
  /** 输入框里默认的工作环境 */
  isolation: IsolationMode
  /** 外观主题 */
  theme: string
  /** 对话字号 */
  fontSize: number
  /** 是否看过了新手引导 */
  onboarded: boolean
  /** 计划模式：发出去的消息前面加一句"先出计划，确认后再动手" */
  planMode: boolean
  /** 夜间排队：不在折扣时段时先排队，到点自动发送 */
  nightQueue: boolean
  /** 界面语言，默认中文 */
  language: Language
  /** 额度面板里手填的各家总量/已用 */
  quotaPlans: QuotaPlan[]
  /** 用户自定义任务模板 */
  customTemplates: TaskTemplate[]
  /** 用户改过的快捷键 */
  shortcutOverrides: ShortcutOverrides
}

export const THEMES = [
  { id: 'light', labelKey: 'theme.light' as StringKey, swatch: 'linear-gradient(135deg,#ffffff 55%,#0d0d0d 55%)' },
  { id: 'dark', labelKey: 'theme.dark' as StringKey, swatch: 'linear-gradient(135deg,#212121 55%,#ececec 55%)' },
  { id: 'system', labelKey: 'theme.system' as StringKey, swatch: 'linear-gradient(90deg,#ffffff 50%,#212121 50%)' },
  { id: 'green', labelKey: 'theme.green' as StringKey, swatch: 'linear-gradient(135deg,#eef4ea 55%,#5b8c5a 55%)' },
  { id: 'cyber', labelKey: 'theme.cyber' as StringKey, swatch: 'linear-gradient(135deg,#17122b 55%,#a855f7 55%)' },
  { id: 'classic', labelKey: 'theme.classic' as StringKey, swatch: 'linear-gradient(135deg,#eef4fb 55%,#2b7cd3 55%)' },
  { id: 'aurora', labelKey: 'theme.aurora' as StringKey, swatch: 'linear-gradient(135deg,#667eea,#764ba2,#f093fb,#4facfe)' }
] as const

/** 主题在当前界面语言下的名字 */
export const themeLabel = (theme: (typeof THEMES)[number], lang: Language = 'zh'): string => t(lang, theme.labelKey)

const KEY = 'tuforge-prefs'
const LEGACY: Record<string, string> = { theme: 'tuforge-theme', fontSize: 'tuforge-font', onboarded: 'tuforge-onboarded' }

const DEFAULTS: Prefs = {
  sidebarCollapsed: false,
  panelWidth: 420,
  isolation: 'local',
  theme: 'dark',
  fontSize: 15,
  onboarded: false,
  planMode: false,
  nightQueue: false,
  language: 'zh',
  quotaPlans: defaultQuotaPlans(),
  customTemplates: [],
  shortcutOverrides: {}
}

/** 把旧版本分开存的几个键并进来，只并一次 */
function migrate(prefs: Prefs): Prefs {
  const next = { ...prefs }
  const theme = localStorage.getItem(LEGACY.theme)
  if (theme) next.theme = theme
  const font = Number(localStorage.getItem(LEGACY.fontSize))
  if (font >= 13 && font <= 19) next.fontSize = font
  if (localStorage.getItem(LEGACY.onboarded)) next.onboarded = true
  return next
}

export function loadPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(KEY)
    // 新版本第一次打开：把旧版本的设置接过来
    if (raw === null) return migrate(DEFAULTS)
    const saved = JSON.parse(raw) as Partial<Prefs>
    const merged = { ...DEFAULTS, ...saved }
    if (!THEMES.some((t) => t.id === merged.theme)) merged.theme = DEFAULTS.theme
    if (!Array.isArray(merged.quotaPlans) || !merged.quotaPlans.length) merged.quotaPlans = defaultQuotaPlans()
    merged.customTemplates = sanitizeTemplates(merged.customTemplates)
    if (!merged.shortcutOverrides || typeof merged.shortcutOverrides !== 'object') merged.shortcutOverrides = {}
    return merged
  } catch {
    return { ...DEFAULTS }
  }
}

export function savePrefs(prefs: Prefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs))
  } catch { /* 存不下就算了，下次还是默认值 */ }
}

/** 最近打开过的项目目录 */
export function recentWorkspaces(current: string): string[] {
  try {
    const list = JSON.parse(localStorage.getItem('tuforge-workspaces') ?? '[]') as string[]
    return list.filter((w) => typeof w === 'string' && w !== current).slice(0, 6)
  } catch {
    return []
  }
}

export function rememberWorkspace(dir: string): void {
  try {
    const list = JSON.parse(localStorage.getItem('tuforge-workspaces') ?? '[]') as string[]
    const next = [dir, ...list.filter((w) => typeof w === 'string' && w !== dir)].slice(0, 8)
    localStorage.setItem('tuforge-workspaces', JSON.stringify(next))
  } catch { /* 忽略 */ }
}

/** 置顶的线程 */
export function loadPinned(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem('tuforge-pinned') ?? '[]') as unknown
    return Array.isArray(list) ? list.filter((x) => typeof x === 'string') : []
  } catch {
    return []
  }
}

export function savePinned(ids: string[]): void {
  try {
    localStorage.setItem('tuforge-pinned', JSON.stringify(ids))
  } catch { /* 忽略 */ }
}

export function usePrefs(): [Prefs, (patch: Partial<Prefs>) => void] {
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs)
  useEffect(() => savePrefs(prefs), [prefs])
  // "跟随系统"时系统切换深浅色要跟着变
  useEffect(() => {
    const apply = (): void => {
      const dark = window.matchMedia('(prefers-color-scheme: dark)').matches
      document.documentElement.dataset.theme = prefs.theme === 'system' ? (dark ? 'dark' : 'light') : prefs.theme
    }
    apply()
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    mq.addEventListener('change', apply)
    document.documentElement.style.setProperty('--chat-font', `${prefs.fontSize}px`)
    document.documentElement.lang = prefs.language === 'en' ? 'en' : 'zh-CN'
    return () => mq.removeEventListener('change', apply)
  }, [prefs.theme, prefs.fontSize, prefs.language])
  const update = useCallback((patch: Partial<Prefs>) => setPrefs((prev) => ({ ...prev, ...patch })), [])
  return [prefs, update]
}
