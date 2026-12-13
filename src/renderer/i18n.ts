// 界面语言包骨架：先覆盖设置页签、外观页和输入框等主要文案，其余界面仍是中文。
// 默认中文；切到英文时没翻译到的文案回退中文，不会出现空白。
export type Language = 'zh' | 'en'

const STRINGS = {
  'settings.title': { zh: '设置', en: 'Settings' },
  'settings.tab.model': { zh: '模型', en: 'Model' },
  'settings.tab.project': { zh: '项目', en: 'Project' },
  'settings.tab.worktree': { zh: '工作树', en: 'Worktree' },
  'settings.tab.appearance': { zh: '外观', en: 'Appearance' },
  'settings.tab.about': { zh: '数据与关于', en: 'Data & About' },
  'appearance.theme': { zh: '外观主题', en: 'Theme' },
  'appearance.fontSize': { zh: '对话字号', en: 'Chat font size' },
  'appearance.language': { zh: '界面语言', en: 'Language' },
  'appearance.languageHint': { zh: '目前只翻译了设置页签等主要文案，其余界面仍是中文。', en: 'Only major labels are translated so far; the rest stays in Chinese.' },
  'composer.placeholder': { zh: '描述任务，@ 引用文件，/ 查看命令', en: 'Describe the task, @ to reference files, / for commands' },
  'sidebar.newTask': { zh: '新任务', en: 'New task' }
} as const

export type StringKey = keyof typeof STRINGS

export function t(lang: Language, key: StringKey): string {
  return STRINGS[key][lang] ?? STRINGS[key].zh
}
