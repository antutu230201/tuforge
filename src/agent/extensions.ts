// 插件发现：列出当前工作区会加载的 Skills 和 MCP 服务器，给设置页展示。
// 只读配置、不启动任何 MCP 子进程；真正连接发生在发消息时（见 mcp.ts）。
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export interface ExtensionInfo {
  kind: 'skill' | 'mcp'
  name: string
  /** 来源文件路径 */
  source: string
  /** 配置里声明了就视为启用；解析失败的标为未启用并说明原因 */
  enabled: boolean
  detail: string
}

export function listExtensions(workspace: string, home: string = homedir()): ExtensionInfo[] {
  const out: ExtensionInfo[] = []
  // Skills：~/.tuforge/skills（市场装到这里）和 <workspace>/.tuforge/skills，后者同名覆盖前者
  const skillDirs = [join(home, '.tuforge', 'skills'), ...(workspace ? [join(workspace, '.tuforge', 'skills')] : [])]
  const skillsByName = new Map<string, ExtensionInfo>()
  for (const skillsDir of skillDirs) {
    try {
      for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const file = join(skillsDir, entry.name, 'SKILL.md')
        const ok = existsSync(file) && readFileSync(file, 'utf8').trim().length > 0
        skillsByName.set(entry.name, {
          kind: 'skill', name: entry.name, source: file, enabled: ok,
          detail: ok ? '新任务会自动注入系统提示' : '没有 SKILL.md 或内容为空，不会加载'
        })
      }
    } catch { /* 没有 skills 目录就不列 */ }
  }
  out.push(...skillsByName.values())
  // MCP：~/.tuforge/mcp.json 和 <workspace>/.tuforge/mcp.json，后者同名覆盖前者
  const files = [join(home, '.tuforge', 'mcp.json'), ...(workspace ? [join(workspace, '.tuforge', 'mcp.json')] : [])]
  const byName = new Map<string, ExtensionInfo>()
  for (const file of files) {
    if (!existsSync(file)) continue
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as { mcpServers?: Record<string, { command?: string; args?: string[] }> }
      for (const [name, cfg] of Object.entries(parsed.mcpServers ?? {})) {
        byName.set(name, {
          kind: 'mcp', name, source: file, enabled: Boolean(cfg.command),
          detail: cfg.command ? `启动命令：${cfg.command}${cfg.args?.length ? ` ${cfg.args.join(' ')}` : ''}` : '没写 command，不会连接'
        })
      }
    } catch {
      out.push({ kind: 'mcp', name: '（配置解析失败）', source: file, enabled: false, detail: 'mcp.json 不是合法 JSON，里面的服务器都不会连接' })
    }
  }
  out.push(...byName.values())
  return out
}
