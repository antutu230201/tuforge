// 快捷键定义与匹配。键位对齐 Codex 桌面版：Windows/Linux 用 Ctrl，macOS 用 Cmd。
// 只做判断，不碰 DOM 事件本身，方便单测。
import { t, type Language, type StringKey } from '../i18n'

export type ShortcutAction =
  | 'new-thread'
  | 'toggle-terminal'
  | 'toggle-review'
  | 'toggle-browser'
  | 'toggle-files'
  | 'focus-model'
  | 'show-shortcuts'
  | 'open-settings'
  | 'pick-workspace'
  | 'toggle-sidebar'
  | 'command-menu'
  | 'next-attention'
  | 'stop'
  // 这几个和焦点有关，由对应的组件自己处理，这里只用来列进"快捷键说明"
  | 'send'
  | 'approve'
  | 'reject'

/** 和键盘事件长得一样的最小结构：测试里可以直接造 */
export interface KeyLike {
  key: string
  code: string
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
  shiftKey: boolean
  /** 按住不放时为 true：切换类的操作不该连着触发 */
  repeat?: boolean
  /** 输入法正在选字 */
  isComposing?: boolean
}

export type ShortcutGroup = 'global' | 'panels' | 'chat' | 'approval'

export interface ShortcutDef {
  action: ShortcutAction
  /** 内部记法，如 Ctrl+Shift+G；显示时按系统换成符号 */
  keys: string
  label: string
  group: string
  groupId: ShortcutGroup
}

interface ShortcutSpec {
  action: ShortcutAction
  keys: string
  labelKey: StringKey
  groupId: ShortcutGroup
}

const GROUP_KEYS: Record<ShortcutGroup, StringKey> = {
  global: 'shortcut.groupGlobal',
  panels: 'shortcut.groupPanels',
  chat: 'shortcut.groupChat',
  approval: 'shortcut.groupApproval'
}

const SPECS: ShortcutSpec[] = [
  { action: 'new-thread', keys: 'Ctrl+N', labelKey: 'shortcut.newThread', groupId: 'global' },
  { action: 'toggle-sidebar', keys: 'Ctrl+B', labelKey: 'shortcut.toggleSidebar', groupId: 'global' },
  { action: 'next-attention', keys: 'Ctrl+Alt+A', labelKey: 'shortcut.nextAttention', groupId: 'global' },
  { action: 'command-menu', keys: 'Ctrl+K', labelKey: 'shortcut.commandMenu', groupId: 'global' },
  { action: 'open-settings', keys: 'Ctrl+,', labelKey: 'shortcut.openSettings', groupId: 'global' },
  { action: 'pick-workspace', keys: 'Ctrl+O', labelKey: 'shortcut.pickWorkspace', groupId: 'global' },
  { action: 'show-shortcuts', keys: 'Ctrl+/', labelKey: 'shortcut.showShortcuts', groupId: 'global' },
  { action: 'toggle-terminal', keys: 'Ctrl+J', labelKey: 'shortcut.toggleTerminal', groupId: 'panels' },
  { action: 'toggle-review', keys: 'Ctrl+Shift+G', labelKey: 'shortcut.toggleReview', groupId: 'panels' },
  { action: 'toggle-browser', keys: 'Ctrl+T', labelKey: 'shortcut.toggleBrowser', groupId: 'panels' },
  { action: 'toggle-files', keys: 'Ctrl+Shift+E', labelKey: 'shortcut.toggleFiles', groupId: 'panels' },
  { action: 'focus-model', keys: 'Ctrl+Shift+M', labelKey: 'shortcut.focusModel', groupId: 'chat' },
  { action: 'send', keys: 'Enter', labelKey: 'shortcut.send', groupId: 'chat' },
  { action: 'stop', keys: 'Esc', labelKey: 'shortcut.stop', groupId: 'chat' },
  { action: 'approve', keys: 'Enter', labelKey: 'shortcut.approve', groupId: 'approval' },
  { action: 'reject', keys: 'Esc', labelKey: 'shortcut.reject', groupId: 'approval' }
]

/** 某个语言下的快捷键表（说明和分组名跟着界面语言走） */
export function shortcutsFor(lang: Language = 'zh', overrides: ShortcutOverrides = {}): ShortcutDef[] {
  return SPECS.map((spec) => ({
    action: spec.action,
    keys: overrides[spec.action] || spec.keys,
    label: t(lang, spec.labelKey),
    group: t(lang, GROUP_KEYS[spec.groupId]),
    groupId: spec.groupId
  }))
}

export const SHORTCUTS: ShortcutDef[] = shortcutsFor('zh')

const mod = (e: KeyLike): boolean => e.ctrlKey || e.metaKey
/** 没按 Alt / Shift 的时候才认 */
const bare = (e: KeyLike): boolean => !e.altKey && !e.shiftKey
const isKey = (e: KeyLike, code: string, key: string): boolean => e.code === code || e.key.toLowerCase() === key

/** 按下这组键对应哪个操作；不是快捷键（或者输入法正在选字）返回 null */
export function matchShortcut(e: KeyLike): ShortcutAction | null {
  // 输入法选字时的按键是给候选词的，不能当成快捷键（否则中文用户按 Enter 上屏会误触发送）
  if (e.isComposing || e.key === 'Process') return null
  // 按住不放只触发一次切换
  if (e.repeat) return null
  if (mod(e)) {
    if (e.altKey && !e.shiftKey && isKey(e, 'KeyA', 'a')) return 'next-attention'
    if (!e.altKey && !e.shiftKey) {
      if (isKey(e, 'KeyN', 'n')) return 'new-thread'
      if (isKey(e, 'KeyB', 'b')) return 'toggle-sidebar'
      if (isKey(e, 'KeyK', 'k')) return 'command-menu'
      if (isKey(e, 'KeyJ', 'j')) return 'toggle-terminal'
      if (isKey(e, 'KeyT', 't')) return 'toggle-browser'
      if (isKey(e, 'KeyO', 'o')) return 'pick-workspace'
      if (isKey(e, 'Comma', ',')) return 'open-settings'
      if (isKey(e, 'Slash', '/')) return 'show-shortcuts'
    }
    if (e.shiftKey && !e.altKey) {
      if (isKey(e, 'KeyG', 'g')) return 'toggle-review'
      if (isKey(e, 'KeyE', 'e')) return 'toggle-files'
      if (isKey(e, 'KeyM', 'm')) return 'focus-model'
    }
  }
  return null
}

export const isMac = (): boolean =>
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent)

/** 把 "Ctrl+Shift+G" 换成当前系统上看到的符号；Ctrl 和 Cmd 在这里是一回事 */
export function formatKeys(keys: string, mac = isMac()): string {
  if (!mac) return keys
  return keys
    .split('+')
    .map((part) => ({ Ctrl: '⌘', Shift: '⇧', Alt: '⌥', Enter: '↵', Esc: 'Esc' })[part] ?? part)
    .join('')
}

// ───────────── 自定义快捷键 ─────────────

/** 用户改过的键位：action → 组合键（如 Ctrl+Shift+N）。没改的不出现 */
export type ShortcutOverrides = Partial<Record<ShortcutAction, string>>

/** 能自定义的操作：全局和面板类的（发送/审批跟焦点有关，不开放） */
export const CUSTOMIZABLE: ShortcutAction[] = SPECS.filter((s) => s.groupId === 'global' || s.groupId === 'panels' || s.action === 'focus-model').map((s) => s.action)

export const defaultKeys = (action: ShortcutAction): string => SPECS.find((s) => s.action === action)?.keys ?? ''
export const effectiveKeys = (action: ShortcutAction, overrides: ShortcutOverrides = {}): string => overrides[action] || defaultKeys(action)

/** 把一次按键变成内部记法；只是修饰键本身返回 null */
export function comboOf(e: KeyLike): string | null {
  const key = e.key
  if (['Control', 'Meta', 'Alt', 'Shift'].includes(key)) return null
  const parts: string[] = []
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl')
  if (e.altKey) parts.push('Alt')
  if (e.shiftKey) parts.push('Shift')
  const main = key.length === 1 ? key.toUpperCase() : key === ' ' ? 'Space' : key
  parts.push(main)
  return parts.join('+')
}

/** 新组合键和谁冲突（包括没开放自定义的）；不冲突返回 null */
export function shortcutConflict(action: ShortcutAction, keys: string, overrides: ShortcutOverrides = {}): ShortcutAction | null {
  for (const spec of SPECS) {
    if (spec.action === action) continue
    if (effectiveKeys(spec.action, overrides) === keys) return spec.action
  }
  return null
}

/** 带覆盖的匹配：先查用户改过的，没命中再走默认表（被改走的默认键不再触发原操作） */
export function matchShortcutWith(e: KeyLike, overrides: ShortcutOverrides = {}): ShortcutAction | null {
  if (e.isComposing || e.key === 'Process' || e.repeat) return null
  const combo = comboOf(e)
  if (combo) {
    for (const [action, keys] of Object.entries(overrides)) {
      if (keys === combo) return action as ShortcutAction
    }
  }
  const fallback = matchShortcut(e)
  if (fallback && overrides[fallback]) return null
  return fallback
}
