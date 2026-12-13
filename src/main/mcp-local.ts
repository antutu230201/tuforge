// 内置 MCP 服务端：跟安装包一起发，运行时直接指向本地文件。
// 之前的做法是往 mcp.json 里写 `npx -y 包名`，每次冷启动都要先去 npm 下载，
// 网络一慢就几十秒——而这段等待卡在第一次模型请求之前，表现就是"一直运行中"。
// 内置之后：本地文件 + Electron 的 node 模式，零网络、百毫秒级启动。
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { McpServerConfig } from '../agent/mcp'

/**
 * 单元测试是拿纯 node 跑的（node --import tsx --test），那里 `electron` 模块导出的只是一个路径字符串，
 * 命名导入 app 会得到 undefined。取不到 app 就当作"没有内置服务端"，别让 isPackaged 把整轮对话炸掉。
 */
const electronApp = app as typeof app | undefined

/** 打包后在 app.asar.unpacked（electron-builder.yml 里配了 asarUnpack），开发时在项目目录 */
function builtinDir(): string | null {
  if (!electronApp) return null
  return electronApp.isPackaged
    ? join(process.resourcesPath, 'app.asar.unpacked', 'packages', 'cost-mcp', 'dist')
    : join(electronApp.getAppPath(), 'packages', 'cost-mcp', 'dist')
}

/** 成本管家：随应用发布的那一份 */
export const COST_BUTLER_ID = 'cost-butler'

/** 内置服务端的启动配置；没打包进来（或没构建、或不在 Electron 里跑）就返回 null，调用方退回 npx */
export function costButlerConfig(): McpServerConfig | null {
  const dir = builtinDir()
  if (!dir) return null
  const entry = join(dir, 'cost-butler.bundle.mjs')
  if (!existsSync(entry)) return null
  return {
    command: process.execPath,
    args: [entry],
    env: { ELECTRON_RUN_AS_NODE: '1' }
  }
}

/** 现在跑在 Electron 里吗（单元测试用纯 node 跑，不需要也不该去拉 MCP 子进程） */
export function mcpEnabled(): boolean {
  return Boolean(electronApp)
}

/** 传给引擎层的覆盖表：内置的优先于 mcp.json 里的同名条目 */
export function builtinMcpOverrides(): Record<string, McpServerConfig> {
  const cost = costButlerConfig()
  return cost ? { [COST_BUTLER_ID]: cost } : {}
}
