// 插件市场（本地版）：精选清单随应用打包，不联网下载未知代码。
// 安装就是把清单里写死的内容写进 ~/.tuforge：MCP 合并进 mcp.json，Skills 写 skills/<名字>/SKILL.md。
// 这两个位置正是 extensions.ts / mcp.ts / context 加载时会扫描的路径，装完新任务立刻能用。
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export interface MarketplaceEntry {
  id: string
  kind: 'mcp' | 'skill'
  /** 装好之后的名字：MCP 是 mcp.json 里的键，Skill 是 skills/ 下的目录名 */
  name: string
  /** MCP 的启动配置（kind 为 mcp 时有） */
  mcp?: { command: string; args?: string[]; env?: Record<string, string> }
  /** Skill 的 SKILL.md 全文（kind 为 skill 时有） */
  skill?: string
}

export interface MarketplaceItem {
  id: string
  kind: 'mcp' | 'skill'
  name: string
  installed: boolean
}

/** 精选清单。标题和介绍在渲染层语言包里（market.<id>.title / .desc），这里只放安装内容。 */
export const MARKETPLACE: MarketplaceEntry[] = [
  {
    id: 'cost-butler',
    kind: 'mcp',
    name: 'cost-butler',
    mcp: { command: 'npx', args: ['-y', 'cost-butler-mcp'] }
  },
  {
    id: 'code-review',
    kind: 'skill',
    name: 'code-review',
    skill: `# 代码审查

当用户让你审查代码、看 diff 或检查改动时，按这个顺序做：

1. 先读改动涉及的完整文件和调用方，不要只看 diff 片段就下结论。
2. 按严重程度列问题：会出错的 bug、安全问题（注入、越权、密钥泄漏）、数据丢失风险优先；其次是边界情况没处理、错误被吞掉、并发与资源泄漏；最后才是命名和风格。
3. 每条问题给出文件和行号、为什么是问题、一个具体的触发场景，并给出改法。没有把握的标明是猜测，不要装作确定。
4. 检查测试：新逻辑有没有对应测试，测试是不是在验证行为而不是复述实现。
5. 没发现问题就直说，并说明你实际检查了哪些方面，不要为了凑数挑无关紧要的毛病。
6. 除非用户要求，不要直接改代码；先把审查结果讲清楚。
`
  },
  {
    id: 'write-tests',
    kind: 'skill',
    name: 'write-tests',
    skill: `# 写测试

当用户让你写测试、补测试或修一个 bug 时：

1. 先看项目现有的测试框架、目录和命名习惯，沿用它，不要引入新框架。
2. 修 bug 时先写一个能复现 bug 的失败测试，跑一遍确认它确实失败，再改代码让它通过。
3. 测试验证行为和结果，不断言实现细节；一个测试只验一件事，名字说清"什么情况下应该怎样"。
4. 覆盖正常路径、边界值（空、零、最大值）和错误路径（非法输入、依赖失败）。
5. 不要 mock 掉被测逻辑本身；只 mock 外部边界（网络、时钟、文件系统之外的服务）。
6. 写完实际运行测试并把结果告诉用户；跑不过就如实说，不要声称通过。
`
  },
  {
    id: 'docs-writing',
    kind: 'skill',
    name: 'docs-writing',
    skill: `# 写文档

当用户让你写 README、使用说明或代码注释时：

1. 先读代码和现有文档，写实际存在的行为，不编造功能、参数或默认值。
2. README 顺序：这是什么、怎么安装、最小可用示例、常用配置、常见问题。示例要能直接复制运行。
3. 用读者的语言写，句子短；术语第一次出现时解释一句。
4. 注释只解释"为什么"和不明显的约束，不复述代码在做什么。
5. 改了行为就同步改文档里对应的说法；发现文档与代码不一致时指出来。
6. 命令、路径、配置键名逐字核对后再写进去。
`
  }
]

function entryOf(id: string): MarketplaceEntry {
  const entry = MARKETPLACE.find((item) => item.id === id)
  // id 只能来自上面的清单，绝不拿界面传来的字符串拼路径
  if (!entry) throw new Error(`市场里没有这个插件：${id}`)
  return entry
}

const mcpFile = (home: string): string => join(home, '.tuforge', 'mcp.json')
const skillDir = (home: string, name: string): string => join(home, '.tuforge', 'skills', name)

function readMcpConfig(home: string): { mcpServers?: Record<string, unknown> } {
  const file = mcpFile(home)
  if (!existsSync(file)) return {}
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as { mcpServers?: Record<string, unknown> }
  } catch {
    // 配置坏了就停下来让用户修，绝不覆盖掉他原有的配置
    throw new Error(`${file} 不是合法的 JSON，请先修好它再安装插件`)
  }
}

function writeMcpConfig(home: string, config: { mcpServers?: Record<string, unknown> }): void {
  mkdirSync(join(home, '.tuforge'), { recursive: true })
  writeFileSync(mcpFile(home), JSON.stringify(config, null, 2))
}

function isInstalled(entry: MarketplaceEntry, home: string): boolean {
  if (entry.kind === 'skill') {
    const file = join(skillDir(home, entry.name), 'SKILL.md')
    return existsSync(file) && readFileSync(file, 'utf8').trim().length > 0
  }
  try {
    return Boolean(readMcpConfig(home).mcpServers?.[entry.name])
  } catch {
    return false
  }
}

/** 市场清单 + 每项装没装。mcp.json 坏了时 MCP 项显示未安装，点安装会报具体的错 */
export function marketplaceStatus(home: string = homedir()): MarketplaceItem[] {
  return MARKETPLACE.map((entry) => ({ id: entry.id, kind: entry.kind, name: entry.name, installed: isInstalled(entry, home) }))
}

/**
 * mcpOverride：主进程传进来的内置服务端配置（如随应用打包的成本管家）。
 * 有内置的就写内置的——清单里的 npx 写法只是没打包时的兜底，
 * 而且 cost-butler-mcp 还没发到 npm，写 npx 等于装了个启动不了的配置。
 */
export function installMarketplaceItem(
  id: string,
  home: string = homedir(),
  mcpOverride?: { command: string; args?: string[]; env?: Record<string, string> }
): MarketplaceItem[] {
  const entry = entryOf(id)
  if (entry.kind === 'skill') {
    mkdirSync(skillDir(home, entry.name), { recursive: true })
    writeFileSync(join(skillDir(home, entry.name), 'SKILL.md'), entry.skill ?? '')
  } else {
    const config = readMcpConfig(home)
    config.mcpServers = { ...config.mcpServers, [entry.name]: mcpOverride ?? entry.mcp }
    writeMcpConfig(home, config)
  }
  return marketplaceStatus(home)
}

export function uninstallMarketplaceItem(id: string, home: string = homedir()): MarketplaceItem[] {
  const entry = entryOf(id)
  if (entry.kind === 'skill') {
    // 只删清单里这个技能自己的目录
    rmSync(skillDir(home, entry.name), { recursive: true, force: true })
  } else {
    const config = readMcpConfig(home)
    if (config.mcpServers?.[entry.name]) {
      delete config.mcpServers[entry.name]
      writeMcpConfig(home, config)
    }
  }
  return marketplaceStatus(home)
}
