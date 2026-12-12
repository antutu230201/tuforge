// MCP 客户端：读取 mcp.json 配置，连接 stdio MCP 服务器，把其工具并入 agent 工具集
import { readFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import type { Tool } from './types'

interface McpServerConfig { command: string; args?: string[]; env?: Record<string, string> }

/** 已连接的服务器：按 工作区+名称+配置 缓存复用，避免每发一条消息就拉起一批新进程 */
const connected = new Map<string, Promise<Tool[]>>()
const clients = new Set<Client>()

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
    const key = `${resolve(workspace)}\n${name}\n${JSON.stringify(cfg)}`
    let pending = connected.get(key)
    if (!pending) {
      pending = connect(name, cfg).catch(() => {
        connected.delete(key) // 连不上的不缓存，下次再试
        return []
      })
      connected.set(key, pending)
    }
    tools.push(...(await pending))
  }
  return tools
}

/** 应用退出时关闭所有 MCP 子进程 */
export async function closeMcpClients(): Promise<void> {
  connected.clear()
  const all = [...clients]
  clients.clear()
  await Promise.allSettled(all.map((c) => c.close()))
}

async function connect(name: string, cfg: McpServerConfig): Promise<Tool[]> {
  const client = new Client({ name: 'tuforge', version: '0.1.0' })
  await client.connect(new StdioClientTransport({ command: cfg.command, args: cfg.args ?? [], env: { ...process.env, ...cfg.env } as Record<string, string> }))
  clients.add(client)
  const listed = await client.listTools()
  return listed.tools.map((t) => ({
    name: `mcp_${name}_${t.name}`,
    description: `[MCP:${name}] ${t.description ?? t.name}`,
    parameters: (t.inputSchema ?? { type: 'object', properties: {} }) as Record<string, unknown>,
    requiresApproval: true,
    execute: async (args) => {
      const r = await client.callTool({ name: t.name, arguments: args })
      const content = (r.content as Array<{ type: string; text?: string }>).map((c) => c.text ?? JSON.stringify(c)).join('\n')
      return content || '(无输出)'
    }
  }))
}
