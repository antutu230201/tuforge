// MCP 客户端：读取 mcp.json 配置，连接 stdio MCP 服务器，把其工具并入 agent 工具集
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import type { Tool } from './types'

interface McpServerConfig { command: string; args?: string[]; env?: Record<string, string> }

export async function loadMcpTools(workspace: string): Promise<Tool[]> {
  const files = [join(homedir(), '.tuforge', 'mcp.json'), join(workspace, '.tuforge', 'mcp.json')]
  const servers: Record<string, McpServerConfig> = {}
  for (const f of files) {
    try {
      if (existsSync(f)) Object.assign(servers, (JSON.parse(readFileSync(f, 'utf8')) as { mcpServers?: Record<string, McpServerConfig> }).mcpServers ?? {})
    } catch { /* 配置损坏跳过 */ }
  }
  const tools: Tool[] = []
  for (const [name, cfg] of Object.entries(servers)) {
    try {
      const client = new Client({ name: 'tuforge', version: '0.1.0' })
      await client.connect(new StdioClientTransport({ command: cfg.command, args: cfg.args ?? [], env: { ...process.env, ...cfg.env } as Record<string, string> }))
      const listed = await client.listTools()
      for (const t of listed.tools) {
        tools.push({
          name: `mcp_${name}_${t.name}`,
          description: `[MCP:${name}] ${t.description ?? t.name}`,
          parameters: (t.inputSchema ?? { type: 'object', properties: {} }) as Record<string, unknown>,
          requiresApproval: true,
          execute: async (args) => {
            const r = await client.callTool({ name: t.name, arguments: args })
            const content = (r.content as Array<{ type: string; text?: string }>).map((c) => c.text ?? JSON.stringify(c)).join('\n')
            return content || '(无输出)'
          }
        })
      }
    } catch { /* 单个 MCP 服务器连不上不影响其他 */ }
  }
  return tools
}
