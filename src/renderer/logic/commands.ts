// 输入框里的斜杠命令：/plan、/review、/schedule……
// 大多数命令只是把一段现成的话填进输入框（用户可以再改）；少数是界面动作。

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

export const COMMANDS: Command[] = [
  { name: 'plan', summary: '先出计划，确认后再动手', fill: '先不要改任何文件。用 update_plan 列出完整计划并说明每一步要做什么，等我确认后再执行。任务：' },
  { name: 'review', summary: '审查当前 Git 改动', fill: '审查当前的 Git 改动：指出 bug、风险和可以简化的地方，先不要直接改。' },
  { name: 'test', summary: '跑测试并修掉失败的用例', fill: '运行项目测试，修掉失败的用例，然后重新跑一遍确认。' },
  { name: 'doc', summary: '补 README', fill: '给这个项目补 README：功能、安装、使用方法、目录结构。' },
  { name: 'commit', summary: '写提交信息并提交', fill: '看 Git 改动，写一条中文提交信息（feat: / fix: 开头）并提交。' },
  { name: 'explain', summary: '解释这个项目', fill: '这个项目是做什么的？入口在哪、目录怎么分的、核心流程讲一下。' },
  { name: 'schedule', summary: '创建定时任务（每天 / 每周 / 每隔几分钟）', action: 'schedule' },
  { name: 'new', summary: '新任务', action: 'new' },
  { name: 'clear', summary: '删除当前任务', action: 'clear' },
  { name: 'cost', summary: '查看用量和花费', action: 'cost' },
  { name: 'shortcuts', summary: '快捷键说明', action: 'shortcuts' },
  { name: 'settings', summary: '打开设置', action: 'settings' },
  { name: 'help', summary: '看看都能做什么', action: 'help' }
]

/** 整段输入正好是一条命令（允许后面跟一点说明文字）时返回它 */
export function parseCommand(text: string): { command: Command; args: string } | null {
  const match = /^\/([\w-]+)(?:\s+([\s\S]*))?$/.exec(text.trim())
  if (!match) return null
  const command = COMMANDS.find((c) => c.name === match[1].toLowerCase())
  return command ? { command, args: (match[2] ?? '').trim() } : null
}

/** 输入框里正在打一条命令（光标前是 /xxx）时给出候选，按名字前缀匹配 */
export function suggestCommands(text: string, caret: number = text.length): Command[] {
  const before = text.slice(0, caret)
  const match = /(?:^|\s)\/([\w-]*)$/.exec(before)
  if (!match) return []
  const prefix = match[1].toLowerCase()
  const hits = COMMANDS.filter((c) => c.name.startsWith(prefix))
  // 完全匹配的排第一
  return hits.sort((a, b) => Number(b.name === prefix) - Number(a.name === prefix))
}
