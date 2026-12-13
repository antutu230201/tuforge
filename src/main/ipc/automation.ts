// 定时任务和成本账本的 IPC
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AutomationInput, CostSummary } from '../../shared/types'
import { DAY_MS, budgetStatus, discountWindow, startOfDay, summarize } from '../../../packages/cost-mcp/src/core'
import { loadLedger } from '../../../packages/cost-mcp/src/store'
import type { AppContext } from '../context'
import { costButlerConfig } from '../mcp-local'
import { writeFileAtomic } from '../store'
import { handle, requireString, trustMainWindow } from './util'

const MCP_NAME = 'cost-butler'
const MCP_PACKAGE = 'cost-butler-mcp'

export function registerAutomationIpc(ctx: AppContext): void {
  const trusted = trustMainWindow(ctx.getWindow)
  const announce = () => ctx.emit({ type: 'automations-changed' })

  handle(trusted, 'automation:list', () => ctx.automations.all())

  handle(trusted, 'automation:save', (input: AutomationInput) => {
    if (!input || typeof input !== 'object' || !input.schedule) throw new Error('定时任务的格式不对')
    ctx.automations.save({ ...input, sessionId: typeof input.sessionId === 'string' ? input.sessionId : '', enabled: Boolean(input.enabled) })
    announce()
    return ctx.automations.all()
  })

  handle(trusted, 'automation:remove', (id: string) => {
    ctx.automations.remove(requireString(id, '定时任务'))
    announce()
    return ctx.automations.all()
  })

  handle(trusted, 'automation:run-now', async (id: string) => {
    const ok = await ctx.scheduler.runNow(requireString(id, '定时任务'))
    if (!ok) throw new Error('这个定时任务已经不存在了')
    return ctx.automations.all()
  })

  handle(trusted, 'cost:summary', (days = 7): CostSummary => {
    const count = Math.min(Math.max(Math.floor(Number(days)) || 7, 1), 90)
    const { ledger } = loadLedger(ctx.costFile)
    const from = startOfDay(Date.now()) - (count - 1) * DAY_MS
    const summary = summarize(ledger, { from, groupBy: 'day' })
    const settings = ctx.settings()
    const discount = settings.model ? discountWindow(ledger, { provider: settings.preset, model: settings.model }) : null
    return {
      days: summary.groups.map((g) => ({ day: g.key, tokens: g.promptTokens + g.completionTokens, costs: g.costs })),
      tokens: summary.promptTokens + summary.completionTokens,
      costs: summary.costs,
      budget: budgetStatus(ledger),
      discount: discount && discount.hasDiscount ? discount : null
    }
  })

  /** 把成本管家写进 ~/.tuforge/mcp.json，这样对话里的 agent 也能查账 */
  handle(trusted, 'cost:install', () => {
    const dir = join(homedir(), '.tuforge')
    const file = join(dir, 'mcp.json')
    // 第一次用的时候这个目录还不存在
    mkdirSync(dir, { recursive: true })
    let config: { mcpServers?: Record<string, unknown> } = {}
    if (existsSync(file)) {
      try {
        config = JSON.parse(readFileSync(file, 'utf8')) as typeof config
      } catch {
        throw new Error(`${file} 不是合法的 JSON，请先修好它再加成本管家`)
      }
    }
    const servers = config.mcpServers ?? {}
    const added = !servers[MCP_NAME]
    // 优先写内置的那一份（本地文件 + Electron node 模式）：不再每次冷启动去 npm 拉包
    servers[MCP_NAME] = costButlerConfig() ?? { command: 'npx', args: ['-y', MCP_PACKAGE] }
    config.mcpServers = servers
    writeFileAtomic(file, JSON.stringify(config, null, 2))
    return { added, file }
  })
}
