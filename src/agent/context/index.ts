import { readFile } from 'node:fs/promises'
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
