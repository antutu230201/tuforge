// 快捷键定义与匹配。键位对齐 Codex 桌面版：Windows/Linux 用 Ctrl，macOS 用 Cmd。
// 只做判断，不碰 DOM 事件本身，方便单测。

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

export interface ShortcutDef {
  action: ShortcutAction
  /** 内部记法，如 Ctrl+Shift+G；显示时按系统换成符号 */
  keys: string
  label: string
  group: string
}

export const SHORTCUTS: ShortcutDef[] = [
  { action: 'new-thread', keys: 'Ctrl+N', label: '新任务', group: '全局' },
  { action: 'toggle-sidebar', keys: 'Ctrl+B', label: '显示 / 隐藏侧栏', group: '全局' },
  { action: 'next-attention', keys: 'Ctrl+Alt+A', label: '跳到下一个需要你处理的任务', group: '全局' },
  { action: 'command-menu', keys: 'Ctrl+K', label: '命令菜单', group: '全局' },
  { action: 'open-settings', keys: 'Ctrl+,', label: '设置', group: '全局' },
  { action: 'pick-workspace', keys: 'Ctrl+O', label: '打开文件夹（切换项目）', group: '全局' },
  { action: 'show-shortcuts', keys: 'Ctrl+/', label: '快捷键说明', group: '全局' },
  { action: 'toggle-terminal', keys: 'Ctrl+J', label: '终端面板', group: '面板' },
  { action: 'toggle-review', keys: 'Ctrl+Shift+G', label: 'Review 改动', group: '面板' },
  { action: 'toggle-browser', keys: 'Ctrl+T', label: '内置浏览器', group: '面板' },
  { action: 'toggle-files', keys: 'Ctrl+Shift+E', label: '文件树', group: '面板' },
  { action: 'focus-model', keys: 'Ctrl+Shift+M', label: '选择模型和推理强度', group: '对话' },
  { action: 'send', keys: 'Enter', label: '发送（任务运行中则排队）；Ctrl+Enter 随时发送', group: '对话' },
  { action: 'stop', keys: 'Esc', label: '停止当前任务（没有弹层和面板可关的时候）', group: '对话' },
  { action: 'approve', keys: 'Enter', label: '同意这次工具调用（输入框空着，或焦点不在输入框时）', group: '审批' },
  { action: 'reject', keys: 'Esc', label: '拒绝这次工具调用', group: '审批' }
]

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
