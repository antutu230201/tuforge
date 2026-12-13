// MCP 客户端：读取 mcp.json 配置，连接 stdio MCP 服务器，把其工具并入 agent 工具集
import { readFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import type { Tool } from './types'

export interface McpServerConfig { command: string; args?: string[]; env?: Record<string, string> }

/** 已连接的服务器：按 工作区+名称+配置 缓存复用，避免每发一条消息就拉起一批新进程 */
const connected = new Map<string, Promise<Tool[]>>()
const clients = new Set<Client>()

/**
 * 连不上就跳过，别拖住整轮对话。
 * 典型场景：配置里写的是 `npx -y 某个包`，没缓存时要先去 npm 拉包——网络一慢就是几十秒，
 * 而这段等待发生在第一次模型请求之前，用户看到的就是"运行中"一直转圈。
 * 超时的服务器在 RETRY_AFTER 内不再重试，免得每条消息都白等一次。
 */
const CONNECT_TIMEOUT = 6000
const RETRY_AFTER = 5 * 60_000
const failedAt = new Map<string, number>()

export async function loadMcpTools(workspace: string, overrides: Record<string, McpServerConfig> = {}): Promise<Tool[]> {
  const files = [join(homedir(), '.tuforge', 'mcp.json'), join(workspace, '.tuforge', 'mcp.json')]
  const servers: Record<string, McpServerConfig> = {}
  for (const f of files) {
    try {
      if (existsSync(f)) Object.assign(servers, (JSON.parse(readFileSync(f, 'utf8')) as { mcpServers?: Record<string, McpServerConfig> }).mcpServers ?? {})
    } catch { /* 配置损坏跳过 */ }
  }
  // 内置服务端优先：随应用发布的 MCP 直接指向本地文件，不再经 npx 走网络
  Object.assign(servers, overrides)
  const tools: Tool[] = []
  for (const [name, cfg] of Object.entries(servers)) {
    const key = `${resolve(workspace)}\n${name}\n${JSON.stringify(cfg)}`
    const failed = failedAt.get(key)
    if (failed && Date.now() - failed < RETRY_AFTER) continue
    let pending = connected.get(key)
    if (!pending) {
      pending = connect(name, cfg).catch((err: unknown) => {
        // 记下失败时间，过一会儿再给机会；不缓存 promise 本身，免得永久卡在坏服务器上
        failedAt.set(key, Date.now())
        connected.delete(key)
        console.warn(`[mcp] ${name} 不可用，本轮跳过：${err instanceof Error ? err.message : String(err)}`)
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
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const transport = new StdioClientTransport({ command: cfg.command, args: cfg.args ?? [], env: { ...process.env, ...cfg.env } as Record<string, string> })
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${CONNECT_TIMEOUT / 1000} 秒内没能连上（命令：${cfg.command} ${(cfg.args ?? []).join(' ')}）`)), CONNECT_TIMEOUT)
    })
    await Promise.race([client.connect(transport), timeout])
    clients.add(client)
    const listed = await Promise.race([client.listTools(), timeout])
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
  } catch (err) {
    // 超时/连不上：把半启动的客户端关掉，避免留下一堆孤儿进程
    await client.close().catch(() => {})
    throw err
  } finally {
    if (timer) clearTimeout(timer)
  }
}
