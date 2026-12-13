// 任务模板库：内置常用模板 + 用户自定义（存在 prefs 里）。
import type { Language } from '../i18n'

export interface TaskTemplate {
  id: string
  name: string
  text: string
  builtin?: boolean
}

const BUILTIN: Array<{ id: string; name: Record<Language, string>; text: Record<Language, string> }> = [
  {
    id: 'fix-bug',
    name: { zh: '修 bug', en: 'Fix a bug' },
    text: {
      zh: '帮我修一个 bug：先复现并定位根因，再做最小修改，最后跑相关测试验证。现象是：',
      en: 'Fix a bug for me: reproduce it and find the root cause first, then make the smallest change, and run the relevant tests. The symptom is: '
    }
  },
  {
    id: 'add-feature',
    name: { zh: '加功能', en: 'Add a feature' },
    text: {
      zh: '帮我加一个功能：先看现有代码结构和约定，出一个简短方案确认后再动手，改完跑测试。功能是：',
      en: 'Add a feature for me: look at the existing structure and conventions first, propose a short plan for my confirmation, then implement and test. The feature is: '
    }
  },
  {
    id: 'write-test',
    name: { zh: '写测试', en: 'Write tests' },
    text: {
      zh: '给下面的代码补单元测试：覆盖正常路径、边界和出错情况，跑通后汇报覆盖了哪些分支。目标是：',
      en: 'Write unit tests for the following code: cover the happy path, edges, and error cases, run them, and report which branches are covered. Target: '
    }
  },
  {
    id: 'review',
    name: { zh: '代码审查', en: 'Code review' },
    text: {
      zh: '审查当前未提交的改动（git diff）：按严重程度列出问题，每条给出文件、行号和改法；没问题就明确说没问题。',
      en: 'Review the current uncommitted changes (git diff): list issues by severity with file, line, and fix; if there are none, say so clearly.'
    }
  },
  {
    id: 'write-doc',
    name: { zh: '写文档', en: 'Write docs' },
    text: {
      zh: '给这个项目写/更新文档：先读代码和现有 README，写清用途、安装、用法和常见问题，不要编造不存在的功能。',
      en: 'Write or update docs for this project: read the code and existing README first; cover purpose, install, usage, and FAQ. Don’t invent features that don’t exist.'
    }
  }
]

export function builtinTemplates(lang: Language): TaskTemplate[] {
  return BUILTIN.map((item) => ({ id: item.id, name: item.name[lang], text: item.text[lang], builtin: true }))
}

/** 自定义模板去重/限长，存之前过一遍 */
export function sanitizeTemplates(list: unknown): TaskTemplate[] {
  if (!Array.isArray(list)) return []
  const seen = new Set<string>()
  const out: TaskTemplate[] = []
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Partial<TaskTemplate>
    const name = typeof item.name === 'string' ? item.name.trim().slice(0, 40) : ''
    const text = typeof item.text === 'string' ? item.text.slice(0, 4000) : ''
    if (!name || !text.trim() || seen.has(name)) continue
    seen.add(name)
    out.push({ id: typeof item.id === 'string' && item.id ? item.id : `custom-${out.length}`, name, text })
    if (out.length >= 30) break
  }
  return out
}
