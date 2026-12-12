// 成本管家 MCP 服务器：把 core 的能力暴露成工具，stdio 传输，任何 MCP 客户端都能接。
// 所有数据都在本地 JSON 文件里，不联网。
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import * as core from './core.js'
import { defaultLedgerFile, loadLedger, saveLedger } from './store.js'
import { z } from 'zod'

export const SERVER_NAME = 'cost-butler'
export const SERVER_VERSION = '0.1.0'

const tokens = z.number().min(0).describe('token 数量')
const period = z.enum(['daily', 'monthly']).describe('daily = 每天，monthly = 每月')
const GROUP_LABELS: Record<string, string> = { day: '按日期', model: '按模型', agent: '按 agent', provider: '按服务商' }
const PERIOD_LABELS: Record<string, string> = { daily: '每天', monthly: '每月' }

export interface ServerOptions {
  /** 账本文件；默认 ~/.tuforge/costs.json */
  file?: string
}

/** 账本的"读 → 处理 → 写"：一次封装，工具里只写业务 */
export class CostBook {
  constructor(readonly file: string = defaultLedgerFile()) {}

  /** 只读 */
  peek<T>(fn: (ledger: core.Ledger) => T): T {
    return fn(loadLedger(this.file).ledger)
  }

  /** 修改并落盘。fn 抛错时不会写文件 */
  update<T>(fn: (ledger: core.Ledger) => T): T {
    const { ledger } = loadLedger(this.file)
    const result = fn(ledger)
    saveLedger(this.file, ledger)
    return result
  }

  /** 预算使用情况的人话版本，没有设预算时返回空数组 */
  budgetLines(at?: core.TimeInput): string[] {
    return core.budgetStatus(this.peek((ledger) => ledger), at).map((b) => {
      const percent = Number.isFinite(b.ratio) ? `${Math.round(b.ratio * 100)}%` : '∞'
      const resetAt = core.parseTimeInput(b.resetsAt)
      const reset = b.period === 'daily' ? `${core.dayOf(resetAt)} 00:00` : `${core.dayOf(resetAt)}`
      const warn = b.level === 'exceeded' ? '（已超支！）' : b.level === 'warn' ? '（接近上限）' : ''
      return `${PERIOD_LABELS[b.period]}预算 ${core.formatMoney(b.amount, b.currency)}：已用 ${core.formatMoney(b.spent, b.currency)}（${percent}），还剩 ${core.formatMoney(b.remaining, b.currency)}，${reset} 重置${warn}`
    })
  }
}

const ok = (body: string) => ({ content: [{ type: 'text' as const, text: body }] })
const fail = (message: string) => ({ isError: true, content: [{ type: 'text' as const, text: message }] })

/** 工具回调统一兜底：抛出来的错误变成 isError 结果，客户端能看到原因 */
function guarded<Args extends Record<string, unknown>>(fn: (args: Args) => string): (args: Args) => ReturnType<typeof ok> {
  return (args) => {
    try {
      return ok(fn(args))
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err))
    }
  }
}

const moneyAll = (costs: Record<string, number>): string =>
  Object.entries(costs)
    .map(([currency, amount]) => core.formatMoney(amount, currency))
    .join(' + ') || core.formatMoney(0, 'CNY')

const describePrice = (p: core.Price): string => {
  const discount = p.discount ? `，${p.discount.start}–${p.discount.end} ${core.formatDiscount(p.discount.rate)}` : ''
  return `输入 ${core.formatMoney(p.input, p.currency)}，输出 ${core.formatMoney(p.output, p.currency)}${discount}`
}

export function createServer(options: ServerOptions = {}): McpServer {
  const book = new CostBook(options.file)
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION })

  server.registerTool(
    'record_usage',
    {
      title: '记一笔用量',
      description:
        '记录一次模型调用的 token 用量并算出花费。每次调用模型之后用。按价格表匹配单价，落在折扣时段自动打折，并返回预算使用情况。',
      inputSchema: {
        agent: z.string().describe('记账方，如 tuforge、claude-code'),
        model: z.string().describe('模型名'),
        provider: z.string().optional().describe('服务商，如 bailian、deepseek'),
        prompt_tokens: tokens.describe('输入（提示）token 数'),
        completion_tokens: tokens.describe('输出 token 数'),
        session_id: z.string().optional().describe('会话或任务 ID，便于按任务对账'),
        note: z.string().optional().describe('备注')
      }
    },
    guarded((args) => {
      const summary = book.update((ledger) => {
        const record = core.recordUsage(ledger, {
          agent: args.agent,
          model: args.model,
          provider: args.provider,
          promptTokens: args.prompt_tokens,
          completionTokens: args.completion_tokens,
          sessionId: args.session_id,
          note: args.note
        })
        const usage = `输入 ${record.promptTokens.toLocaleString()} / 输出 ${record.completionTokens.toLocaleString()} tokens`
        return record.priced
          ? `已记账 ${core.formatMoney(record.cost, record.currency)}（${args.model}，${usage}${record.discounted ? '，已按折扣时段打折' : ''}）`
          : `已记账，但价格表里没有匹配到 ${args.model} 的价格，这条按 0 计（${usage}）。用 upsert_price 补上价格。`
      })
      return [summary, ...book.budgetLines()].join('\n')
    })
  )

  server.registerTool(
    'cost_summary',
    {
      title: '花费汇总',
      description: '按日期 / 模型 / agent / 服务商汇总一段时间的 token 用量和花费。默认最近 7 天、按模型。',
      inputSchema: {
        days: z.number().int().min(1).max(366).optional().describe('最近多少天，默认 7'),
        from: z.string().optional().describe('起始日期 YYYY-MM-DD（本地时间）；给了 days 就不用给'),
        to: z.string().optional().describe('结束日期 YYYY-MM-DD（不含这天）'),
        group_by: z.enum(['day', 'model', 'agent', 'provider', 'none']).optional().describe('分组方式，默认 model'),
        agent: z.string().optional().describe('只看这个 agent'),
        model: z.string().optional().describe('只看这个模型')
      }
    },
    guarded((args) => {
      const groupBy = args.group_by ?? 'model'
      const from = args.from ? core.parseTimeInput(args.from) : Date.now() - (args.days ?? 7) * core.DAY_MS
      const to = args.to ? core.parseTimeInput(args.to) : undefined
      const lines = book.peek((ledger) => {
        const summary = core.summarize(ledger, { from, to, groupBy, agent: args.agent, model: args.model })
        if (!summary.records) return ['这段时间没有记录。']
        const out = [
          `${summary.records} 次调用：${moneyAll(summary.costs)}，输入 ${summary.promptTokens.toLocaleString()} / 输出 ${summary.completionTokens.toLocaleString()} tokens`
        ]
        if (summary.groups.length) {
          out.push(`${GROUP_LABELS[groupBy]}：`)
          for (const g of summary.groups) {
            out.push(
              `- ${g.key}：${moneyAll(g.costs)}（${g.records} 次，输入 ${g.promptTokens.toLocaleString()} / 输出 ${g.completionTokens.toLocaleString()} tokens）`
            )
          }
        }
        if (summary.unpriced) out.push(`有 ${summary.unpriced} 条记录没匹配到价格，未计入金额。`)
        return out
      })
      return [...lines, ...book.budgetLines()].join('\n')
    })
  )

  server.registerTool(
    'budget_status',
    {
      title: '预算情况',
      description: '查看每日 / 每月预算的已用、剩余和是否超支。',
      inputSchema: {}
    },
    guarded(() => {
      const lines = book.budgetLines()
      return lines.length ? lines.join('\n') : '还没有设置预算。用 set_budget 设置，例如每天 5 元。'
    })
  )

  server.registerTool(
    'set_budget',
    {
      title: '设置预算',
      description: '设置每天或每月的花费上限。amount 传 0 表示取消这个预算。',
      inputSchema: {
        period,
        amount: z.number().min(0).describe('预算金额；0 表示取消'),
        currency: z.string().optional().describe('币种，默认 CNY')
      }
    },
    guarded((args) => {
      const currency = args.currency ?? 'CNY'
      book.update((ledger) => core.setBudget(ledger, args.period, args.amount, currency))
      return args.amount === 0 ? `已取消${PERIOD_LABELS[args.period]}预算。` : `已设置${PERIOD_LABELS[args.period]}预算 ${core.formatMoney(args.amount, currency)}。`
    })
  )

  server.registerTool(
    'list_prices',
    {
      title: '查看价格表',
      description: '列出所有已知单价（每百万 token）和折扣时段。',
      inputSchema: {}
    },
    guarded(() =>
      book.peek((ledger) =>
        ledger.prices.length
          ? ledger.prices.map((p) => `${p.provider} / ${p.model}：${describePrice(p)}${p.note ? ` — ${p.note}` : ''}`).join('\n')
          : '价格表是空的。用 upsert_price 添加。'
      )
    )
  )

  server.registerTool(
    'upsert_price',
    {
      title: '设置单价',
      description: '新增或替换一个单价（每百万 token）。provider 和 model 传 * 表示通配。可选配置折扣时段。',
      inputSchema: {
        provider: z.string().describe('服务商；* 表示任意服务商'),
        model: z.string().describe('模型名；* 表示该服务商下任意模型'),
        input: z.number().min(0).describe('每百万输入 token 的价格'),
        output: z.number().min(0).describe('每百万输出 token 的价格'),
        currency: z.string().optional().describe('币种，默认 CNY'),
        discount_start: z.string().optional().describe('折扣时段开始 HH:MM，本地时间'),
        discount_end: z.string().optional().describe('折扣时段结束 HH:MM；早于开始时间表示跨午夜'),
        discount_rate: z.number().min(0).max(1).optional().describe('折扣系数，0.5 表示 5 折'),
        note: z.string().optional().describe('备注')
      }
    },
    guarded((args) => {
      const discountParts = [args.discount_start, args.discount_end, args.discount_rate]
      if (discountParts.some((part) => part !== undefined) && discountParts.some((part) => part === undefined)) {
        throw new Error('折扣时段需要同时给出 discount_start、discount_end、discount_rate')
      }
      const price = book.update((ledger) =>
        core.upsertPrice(ledger, {
          provider: args.provider,
          model: args.model,
          input: args.input,
          output: args.output,
          currency: args.currency ?? 'CNY',
          ...(args.discount_start !== undefined && args.discount_end !== undefined && args.discount_rate !== undefined
            ? { discount: { start: args.discount_start, end: args.discount_end, rate: args.discount_rate } }
            : {}),
          ...(args.note ? { note: args.note } : {})
        })
      )
      return `已设置 ${price.provider} / ${price.model}：${describePrice(price)}`
    })
  )

  server.registerTool(
    'remove_price',
    {
      title: '删除单价',
      description: '删除一条单价（provider 和 model 要和设置时完全一致）。',
      inputSchema: { provider: z.string(), model: z.string() }
    },
    guarded((args) =>
      book.update((ledger) => core.removePrice(ledger, args.provider, args.model))
        ? `已删除 ${args.provider} / ${args.model} 的单价。`
        : `没有找到 ${args.provider} / ${args.model} 的单价。`
    )
  )

  server.registerTool(
    'discount_window',
    {
      title: '折扣时段',
      description:
        '查这个模型此刻是否在折扣时段；不在的话还要等多久。传入预计的 token 量，还能算出"现在跑"和"等到折扣时段再跑"各花多少，帮你决定要不要把任务推迟到夜间。',
      inputSchema: {
        provider: z.string().optional(),
        model: z.string().optional(),
        prompt_tokens: tokens.optional().describe('预计输入 token 数，用来估算花费'),
        completion_tokens: tokens.optional().describe('预计输出 token 数')
      }
    },
    guarded((args) => {
      const info = book.peek((ledger) =>
        core.discountWindow(ledger, {
          provider: args.provider,
          model: args.model,
          promptTokens: args.prompt_tokens,
          completionTokens: args.completion_tokens
        })
      )
      const name = `${info.provider || '*'}/${info.model || '*'}`
      if (!info.hasDiscount) return `${name} 没有配置折扣时段。`
      const rate = core.formatDiscount(info.rate ?? 1)
      const out = [
        info.active
          ? `${name} 现在就在折扣时段（${rate}），还有 ${info.endsIn} 分钟结束。`
          : `${name} 现在不在折扣时段。${info.startsIn} 分钟后开始（${rate}）。`
      ]
      if (info.costNow !== undefined && info.costInWindow !== undefined) {
        const currency = info.price?.currency ?? 'CNY'
        const estimate = `按 ${(args.prompt_tokens ?? 0).toLocaleString()} 输入 + ${(args.completion_tokens ?? 0).toLocaleString()} 输出 tokens 估算`
        out.push(
          info.active
            ? `${estimate}：现在 ${core.formatMoney(info.costNow, currency)}。`
            : `${estimate}：现在 ${core.formatMoney(info.costNow, currency)}，等到折扣时段 ${core.formatMoney(info.costInWindow, currency)}，可省 ${core.formatMoney(info.costNow - info.costInWindow, currency)}。`
        )
      }
      return out.join('\n')
    })
  )

  server.registerTool(
    'list_records',
    {
      title: '最近记录',
      description: '列出最近的记账明细：时间、agent、模型、token 数、金额。对账或排查"钱花在哪了"的时候用。',
      inputSchema: { limit: z.number().int().min(1).max(100).optional().describe('条数，默认 10') }
    },
    guarded((args) =>
      book.peek((ledger) => {
        const recent = ledger.records.slice(-(args.limit ?? 10)).reverse()
        if (!recent.length) return '还没有任何记录。'
        return recent
          .map((r) => {
            const time = new Date(r.ms).toLocaleString('zh-CN', { hour12: false })
            const flags = r.discounted ? '（折后）' : ''
            return `${time}  ${r.agent}  ${r.model}  ${r.totalTokens.toLocaleString()} tokens  ${core.formatMoney(r.cost, r.currency)}${flags}${r.priced ? '' : '（无价格，按 0 计）'}`
          })
          .join('\n')
      })
    )
  )

  return server
}
