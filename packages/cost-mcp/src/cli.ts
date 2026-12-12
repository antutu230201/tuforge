#!/usr/bin/env node
// 成本管家 MCP 的入口：stdio 传输。stdout 被 MCP 协议占用，日志一律走 stderr。
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { SERVER_NAME, SERVER_VERSION, createServer } from './server.js'

const server = createServer({ file: process.env.TUFORGE_COST_FILE || undefined })

try {
  await server.connect(new StdioServerTransport())
  console.error(`[${SERVER_NAME} v${SERVER_VERSION}] 已启动，账本：${process.env.TUFORGE_COST_FILE || '~/.tuforge/costs.json'}`)
} catch (err) {
  console.error(`[${SERVER_NAME}] 启动失败：${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void server.close().finally(() => process.exit(0))
  })
}
