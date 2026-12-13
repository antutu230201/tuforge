// 输入框里的斜杠命令：/plan、/review、/schedule……
// 大多数命令只是把一段现成的话填进输入框（用户可以再改）；少数是界面动作。
import { t, type Language, type StringKey } from '../i18n'

export type CommandAction = 'clear' | 'schedule' | 'new' | 'shortcuts' | 'help' | 'settings' | 'cost'

export interface Command {
  name: string
  /** 一句话说明，显示在候选菜单里 */
  summary: string
  /** 按下后填进输入框的话 */
  fill?: string
  /** 不经模型、直接执行的界面动作 */
  action?: CommandAction
}

interface CommandSpec {
  name: string
  summaryKey: StringKey
  fillKey?: StringKey
  action?: CommandAction
}

const SPECS: CommandSpec[] = [
  { name: 'plan', summaryKey: 'command.planSummary', fillKey: 'command.planFill' },
  { name: 'review', summaryKey: 'command.reviewSummary', fillKey: 'command.reviewFill' },
  { name: 'test', summaryKey: 'command.testSummary', fillKey: 'command.testFill' },
  { name: 'doc', summaryKey: 'command.docSummary', fillKey: 'command.docFill' },
  { name: 'commit', summaryKey: 'command.commitSummary', fillKey: 'command.commitFill' },
  { name: 'explain', summaryKey: 'command.explainSummary', fillKey: 'command.explainFill' },
  { name: 'schedule', summaryKey: 'command.scheduleSummary', action: 'schedule' },
  { name: 'new', summaryKey: 'command.newSummary', action: 'new' },
  { name: 'clear', summaryKey: 'command.clearSummary', action: 'clear' },
  { name: 'cost', summaryKey: 'command.costSummary', action: 'cost' },
  { name: 'shortcuts', summaryKey: 'command.shortcutsSummary', action: 'shortcuts' },
  { name: 'settings', summaryKey: 'command.settingsSummary', action: 'settings' },
  { name: 'help', summaryKey: 'command.helpSummary', action: 'help' }
]

/** 某个语言下的命令表：说明和填进输入框的话都跟着界面语言走 */
export function commandsFor(lang: Language = 'zh'): Command[] {
  return SPECS.map((spec) => ({
    name: spec.name,
    summary: t(lang, spec.summaryKey),
    ...(spec.fillKey ? { fill: t(lang, spec.fillKey) } : {}),
    ...(spec.action ? { action: spec.action } : {})
  }))
}

export const COMMANDS: Command[] = commandsFor('zh')

/** 整段输入正好是一条命令（允许后面跟一点说明文字）时返回它 */
export function parseCommand(text: string, lang: Language = 'zh'): { command: Command; args: string } | null {
  const match = /^\/([\w-]+)(?:\s+([\s\S]*))?$/.exec(text.trim())
  if (!match) return null
  const command = commandsFor(lang).find((c) => c.name === match[1].toLowerCase())
  return command ? { command, args: (match[2] ?? '').trim() } : null
}

/** 输入框里正在打一条命令（光标前是 /xxx）时给出候选，按名字前缀匹配 */
export function suggestCommands(text: string, caret: number = text.length, lang: Language = 'zh'): Command[] {
  const before = text.slice(0, caret)
  const match = /(?:^|\s)\/([\w-]*)$/.exec(before)
  if (!match) return []
  const prefix = match[1].toLowerCase()
  const hits = commandsFor(lang).filter((c) => c.name.startsWith(prefix))
  // 完全匹配的排第一
  return hits.sort((a, b) => Number(b.name === prefix) - Number(a.name === prefix))
}
