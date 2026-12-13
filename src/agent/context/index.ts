import { readFile, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

const MEMORY_FILES = ['AGENTS.md', 'CLAUDE.md', '.tuforge.md']
const MAX_MEMORY_CHARS = 8_000

/**
 * 上下文层：加载项目记忆文件（AGENTS.md 约定，与 Codex/OpenCode 一致）。
 * 固定前缀放系统提示最前面，利于模型厂商的提示缓存命中、省钱。
 */
export async function loadProjectMemory(workspace: string): Promise<string> {
  for (const name of MEMORY_FILES) {
    try {
      const content = await readFile(join(workspace, name), 'utf8')
      if (content.trim()) {
        return `\n\n## 项目记忆（${name}）\n${content.slice(0, MAX_MEMORY_CHARS)}`
      }
    } catch { /* 文件不存在，试下一个 */ }
  }
  return ''
}
/**
 * Skills：加载 ~/.tuforge/skills（插件市场装到这里，对所有项目生效）和
 * 项目 .tuforge/skills 下的 SKILL.md 注入系统提示；项目里同名的覆盖全局的。
 */
export async function loadSkills(workspace: string, home: string = homedir()): Promise<string> {
  const byName = new Map<string, string>()
  for (const skillsDir of [join(home, '.tuforge', 'skills'), join(workspace, '.tuforge', 'skills')]) {
    try {
      const dirs = await readdir(skillsDir, { withFileTypes: true })
      for (const d of dirs) {
        if (!d.isDirectory()) continue
        try {
          const c = await readFile(join(skillsDir, d.name, 'SKILL.md'), 'utf8')
          if (c.trim()) byName.set(d.name, c.slice(0, 3000))
        } catch { /* 无 SKILL.md 跳过 */ }
      }
    } catch { /* 没有这个目录就跳过 */ }
  }
  const parts = [...byName.entries()].map(([name, content]) => `### 技能：${name}\n${content}`)
  return parts.length ? `\n\n## 可用技能（Skills）\n${parts.join(String.fromCharCode(10, 10))}` : ''
}
