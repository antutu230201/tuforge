// 内置 MCP 服务端：跟安装包一起发，运行时直接指向本地文件。
// 之前的做法是往 mcp.json 里写 `npx -y 包名`，每次冷启动都要先去 npm 下载，
// 网络一慢就几十秒——而这段等待卡在第一次模型请求之前，表现就是"一直运行中"。
// 内置之后：本地文件 + Electron 的 node 模式，零网络、百毫秒级启动。
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { McpServerConfig } from '../agent/mcp'

/** 打包后在 app.asar.unpacked（electron-builder.yml 里配了 asarUnpack），开发时在项目目录 */
function builtinDir(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'app.asar.unpacked', 'packages', 'cost-mcp', 'dist')
    : join(app.getAppPath(), 'packages', 'cost-mcp', 'dist')
}

/** 成本管家：随应用发布的那一份 */
export const COST_BUTLER_ID = 'cost-butler'

/** 内置服务端的启动配置；没打包进来（或没构建）就返回 null，调用方退回 npx */
export function costButlerConfig(): McpServerConfig | null {
  const entry = join(builtinDir(), 'cost-butler.bundle.mjs')
  if (!existsSync(entry)) return null
  return {
    command: process.execPath,
    args: [entry],
    env: { ELECTRON_RUN_AS_NODE: '1' }
  }
}

/** 传给引擎层的覆盖表：内置的优先于 mcp.json 里的同名条目 */
export function builtinMcpOverrides(): Record<string, McpServerConfig> {
  const cost = costButlerConfig()
  return cost ? { [COST_BUTLER_ID]: cost } : {}
}
