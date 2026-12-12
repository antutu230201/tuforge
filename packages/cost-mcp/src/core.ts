// 成本管家的核心：一份本地 JSON 账本 + 一组纯函数。
// 不联网、不依赖 MCP。TuForge 主进程直接复用这一份实现，其它 agent 通过 MCP 工具调用，两边不会算得不一样。
import { randomUUID } from 'node:crypto'

/** 币种，如 CNY、USD */
export type Currency = string

export interface Discount {
  /** 折扣时段的开始 / 结束，HH:MM，按本地时间；结束早于开始表示跨午夜（如 22:00 → 08:00） */
  start: string
  end: string
  /** 折扣系数，0.5 表示 5 折 */
  rate: number
}

export interface Price {
  /** 服务商；'*' 匹配任意服务商 */
  provider: string
  /** 模型名；'*' 匹配任意模型 */
  model: string
  /** 每百万输入 token 的价格 */
  input: number
  /** 每百万输出 token 的价格 */
  output: number
  currency: Currency
  discount?: Discount
  note?: string
}

export interface Budget {
  amount: number
  currency: Currency
}

export type BudgetPeriod = 'daily' | 'monthly'

export interface UsageRecord {
  id: string
  /** ISO 时间 */
  at: string
  /** 时间戳（毫秒），方便筛选 */
  ms: number
  /** 本地日期 YYYY-MM-DD */
  day: string
  /** 本地月份 YYYY-MM */
  month: string
  agent: string
  provider: string
  model: string
  promptTokens: number
  completionTokens: number
  totalTokens: number
  cost: number
  currency: Currency
  /** 这次记账是否落在折扣时段 */
  discounted: boolean
  /** 是否匹配到了价格表；没匹配到时按 0 计 */
  priced: boolean
  sessionId?: string
  note?: string
}

export interface Ledger {
  version: 1
  records: UsageRecord[]
  prices: Price[]
  budgets: Partial<Record<BudgetPeriod, Budget>>
}

/** 接受任意常见的时间写法；不传表示现在 */
export type TimeInput = Date | string | number | undefined

export function toMs(at: TimeInput): number {
  if (at === undefined) return Date.now()
  const ms = at instanceof Date ? at.getTime() : typeof at === 'number' ? at : new Date(at).getTime()
  if (Number.isNaN(ms)) throw new Error(`时间格式无法识别：${String(at)}`)
  return ms
}

const pad = (n: number): string => String(n).padStart(2, '0')

export const DAY_MS = 86_400_000

/**
 * 把字符串解析成时间戳。'YYYY-MM-DD' 按本地日历日的 00:00 算 ——
 * 直接 new Date('2026-12-13') 会被当成 UTC 零点，在东八区就成了当天早上 8 点。
 */
export function parseTimeInput(text: string | number | Date): number {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text).trim())
  if (day) return new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])).getTime()
  return toMs(text as TimeInput)
}

const CURRENCY_SYMBOLS: Record<string, string> = { CNY: '¥', USD: '$', EUR: '€', GBP: '£', JPY: '¥' }

/** 金额的展示：单次调用常常只有 0.00x 这么多，小额多留两位 */
export function formatMoney(amount: number, currency: Currency): string {
  const digits = amount !== 0 && Math.abs(amount) < 0.01 ? 4 : 2
  const body = amount.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
  const symbol = CURRENCY_SYMBOLS[currency.toUpperCase()]
  return symbol ? `${symbol}${body}` : `${body} ${currency}`
}

/** "5 折" 这样的说法；rate 是折扣系数 */
export function formatDiscount(rate: number): string {
  if (rate === 0) return '免费'
  if (rate >= 1) return '无折扣'
  const tenths = rate * 10
  return Number.isInteger(tenths) ? `${tenths} 折` : `${(rate * 100).toFixed(0).replace(/\.0$/, '')}%`
}

export function dayOf(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function monthOf(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`
}

/** 本地某天 00:00 的时间戳 */
export function startOfDay(ms: number): number {
  const d = new Date(ms)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

const positiveMod = (n: number, m: number): number => ((n % m) + m) % m

/** "HH:MM" → 当天第几分钟；格式不对抛错 */
export function parseClock(text: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text.trim())
  if (!m) throw new Error(`时间格式应为 HH:MM，收到：${text}`)
  const hour = Number(m[1])
  const minute = Number(m[2])
  if (hour > 23 || minute > 59) throw new Error(`时间超出范围：${text}`)
  return hour * 60 + minute
}

/** 距折扣时段开始 / 结束还有多少分钟（都 >= 0） */
export function discountCountdown(discount: Discount, at: TimeInput): { active: boolean; minutesToStart: number; minutesToEnd: number } {
  const d = new Date(toMs(at))
  const now = d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60
  const start = parseClock(discount.start)
  const end = parseClock(discount.end)
  if (start === end) return { active: false, minutesToStart: 0, minutesToEnd: 0 }
  return {
    active: start < end ? now >= start && now < end : now >= start || now < end,
    minutesToStart: Math.ceil(positiveMod(start - now, 1440)),
    minutesToEnd: Math.ceil(positiveMod(end - now, 1440))
  }
}

export function inDiscountWindow(discount: Discount, at: TimeInput): boolean {
  return discountCountdown(discount, at).active
}

/**
 * 找价格：先看服务商和模型都完全对得上的，再逐级放宽到 '*'。
 * (服务商, 模型) 都精确 > 一边精确 > 都是 '*'
 */
export function findPrice(prices: Price[], provider?: string, model?: string): Price | undefined {
  let best: { price: Price; score: number } | undefined
  for (const price of prices) {
    const providerScore = price.provider === '*' ? 1 : price.provider === (provider ?? '') ? 2 : 0
    const modelScore = price.model === '*' ? 1 : price.model === (model ?? '') ? 2 : 0
    if (!providerScore || !modelScore) continue
    const score = providerScore * 10 + modelScore
    if (!best || score > best.score) best = { price, score }
  }
  return best?.price
}

const round = (n: number): number => Math.round(n * 1e6) / 1e6

function assertTokens(promptTokens: number, completionTokens: number): void {
  for (const [name, value] of [['prompt_tokens', promptTokens], ['completion_tokens', completionTokens]] as const) {
    if (!Number.isFinite(value) || value < 0) throw new Error(`${name} 必须是不小于 0 的数字，收到：${value}`)
  }
}

export function costOf(price: Price | undefined, promptTokens: number, completionTokens: number, at: TimeInput): { cost: number; discounted: boolean; currency: Currency } {
  assertTokens(promptTokens, completionTokens)
  if (!price) return { cost: 0, discounted: false, currency: 'CNY' }
  const discounted = price.discount ? inDiscountWindow(price.discount, at) : false
  const rate = discounted && price.discount ? price.discount.rate : 1
  const full = (promptTokens / 1e6) * price.input + (completionTokens / 1e6) * price.output
  return { cost: round(full * rate), discounted, currency: price.currency }
}

export interface UsageInput {
  /** 记账方，如 tuforge、claude-code */
  agent: string
  model: string
  provider?: string
  promptTokens: number
  completionTokens: number
  at?: TimeInput
  sessionId?: string
  note?: string
}

/** 记一笔。没匹配到价格时按 0 计，并把 priced 标成 false，方便事后补价重算 */
export function recordUsage(ledger: Ledger, input: UsageInput): UsageRecord {
  const ms = toMs(input.at)
  const price = findPrice(ledger.prices, input.provider, input.model)
  const { cost, discounted, currency } = costOf(price, input.promptTokens, input.completionTokens, ms)
  const record: UsageRecord = {
    id: randomUUID(),
    at: new Date(ms).toISOString(),
    ms,
    day: dayOf(ms),
    month: monthOf(ms),
    agent: input.agent,
    provider: input.provider ?? '',
    model: input.model,
    promptTokens: input.promptTokens,
    completionTokens: input.completionTokens,
    totalTokens: input.promptTokens + input.completionTokens,
    cost,
    currency,
    discounted,
    priced: Boolean(price),
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    ...(input.note ? { note: input.note } : {})
  }
  ledger.records.push(record)
  return record
}

export interface CostGroup {
  key: string
  records: number
  promptTokens: number
  completionTokens: number
  /** 按币种分开统计，不跨币种相加 */
  costs: Record<Currency, number>
}

export interface CostSummary extends Omit<CostGroup, 'key'> {
  /** 没匹配到价格、按 0 计的记录条数 */
  unpriced: number
  groups: CostGroup[]
}

export interface SummaryOptions {
  from?: TimeInput
  to?: TimeInput
  /** 只看某个 agent / 模型 / 服务商 */
  agent?: string
  model?: string
  provider?: string
  groupBy?: 'day' | 'model' | 'agent' | 'provider' | 'none'
}

export function summarize(ledger: Ledger, options: SummaryOptions = {}): CostSummary {
  const from = options.from === undefined ? -Infinity : toMs(options.from)
  const to = options.to === undefined ? Infinity : toMs(options.to)
  const groupBy = options.groupBy ?? 'day'
  const records = ledger.records.filter(
    (r) =>
      r.ms >= from &&
      r.ms < to &&
      (!options.agent || r.agent === options.agent) &&
      (!options.model || r.model === options.model) &&
      (!options.provider || r.provider === options.provider)
  )
  const add = (group: CostGroup, r: UsageRecord): CostGroup => {
    group.records++
    group.promptTokens += r.promptTokens
    group.completionTokens += r.completionTokens
    group.costs[r.currency] = round((group.costs[r.currency] ?? 0) + r.cost)
    return group
  }
  const blank = (key: string): CostGroup => ({ key, records: 0, promptTokens: 0, completionTokens: 0, costs: {} })
  const total = records.reduce((group, r) => add(group, r), blank('total'))
  const buckets = new Map<string, CostGroup>()
  if (groupBy !== 'none') {
    for (const r of records) {
      const key = r[groupBy]
      let bucket = buckets.get(key)
      if (!bucket) {
        bucket = blank(key)
        buckets.set(key, bucket)
      }
      add(bucket, r)
    }
  }
  const { key: _totalKey, ...rest } = total
  return {
    ...rest,
    unpriced: records.filter((r) => !r.priced).length,
    groups: [...buckets.values()].sort((a, b) => a.key.localeCompare(b.key))
  }
}

export interface BudgetStatus {
  period: BudgetPeriod
  amount: number
  currency: Currency
  spent: number
  remaining: number
  /** 已用比例 0–1+ */
  ratio: number
  level: 'ok' | 'warn' | 'exceeded'
  /** 这一周期何时重置，ISO 时间 */
  resetsAt: string
}

/** 用到这个比例就提醒 */
export const BUDGET_WARN_RATIO = 0.8

export function budgetStatus(ledger: Ledger, at: TimeInput = undefined): BudgetStatus[] {
  const ms = toMs(at)
  const day = dayOf(ms)
  const month = monthOf(ms)
  return (['daily', 'monthly'] as const).flatMap((period) => {
    const budget = ledger.budgets[period]
    if (!budget) return []
    // daily 按本地日历日，monthly 按本地日历月
    const spent = round(
      ledger.records
        .filter((r) => r.currency === budget.currency && (period === 'daily' ? r.day === day : r.month === month))
        .reduce((sum, r) => sum + r.cost, 0)
    )
    const resets = new Date(startOfDay(ms))
    if (period === 'daily') resets.setDate(resets.getDate() + 1)
    else resets.setMonth(resets.getMonth() + 1, 1)
    const ratio = budget.amount > 0 ? spent / budget.amount : spent > 0 ? Infinity : 0
    return [{
      period,
      amount: budget.amount,
      currency: budget.currency,
      spent,
      remaining: round(budget.amount - spent),
      ratio,
      level: spent > budget.amount ? 'exceeded' : ratio >= BUDGET_WARN_RATIO ? 'warn' : 'ok',
      resetsAt: resets.toISOString()
    }]
  })
}

export interface DiscountWindowInfo {
  provider: string
  model: string
  /** 匹配到的单价；没匹配到为 null */
  price: { input: number; output: number; currency: Currency } | null
  /** 有没有配置折扣时段 */
  hasDiscount: boolean
  active: boolean
  /** 折扣系数，只在 hasDiscount 时有 */
  rate?: number
  /** 距折扣时段开始的分钟数：不在时段内表示还要等多久；在时段内表示上一轮何时开始，可忽略 */
  startsIn?: number
  /** 距折扣时段结束的分钟数：在时段内表示还剩多久；不在时段内可忽略 */
  endsIn?: number
  /** 按给定的 token 量估算：现在跑 vs 等到折扣时段再跑 */
  costNow?: number
  costInWindow?: number
}

/** 这个模型此刻是否在折扣时段；不在的话还要等多久、等到那时能省多少 */
export function discountWindow(ledger: Ledger, input: { provider?: string; model?: string; at?: TimeInput; promptTokens?: number; completionTokens?: number }): DiscountWindowInfo {
  const ms = toMs(input.at)
  const price = findPrice(ledger.prices, input.provider, input.model)
  const info: DiscountWindowInfo = {
    provider: input.provider ?? '',
    model: input.model ?? '',
    price: price ? { input: price.input, output: price.output, currency: price.currency } : null,
    hasDiscount: Boolean(price?.discount),
    active: false
  }
  if (price?.discount) {
    const countdown = discountCountdown(price.discount, ms)
    info.active = countdown.active
    info.rate = price.discount.rate
    info.startsIn = countdown.minutesToStart
    info.endsIn = countdown.minutesToEnd
  }
  if (input.promptTokens !== undefined || input.completionTokens !== undefined) {
    const promptTokens = input.promptTokens ?? 0
    const completionTokens = input.completionTokens ?? 0
    info.costNow = costOf(price, promptTokens, completionTokens, ms).cost
    if (price?.discount) {
      const full = (promptTokens / 1e6) * price.input + (completionTokens / 1e6) * price.output
      info.costInWindow = round(info.active ? info.costNow : full * price.discount.rate)
    }
  }
  return info
}

export function validatePrice(price: Price): void {
  if (!price.provider) throw new Error('价格必须指定 provider（任意服务商请填 *）')
  if (!price.model) throw new Error('价格必须指定 model（任意模型请填 *）')
  if (!Number.isFinite(price.input) || price.input < 0 || !Number.isFinite(price.output) || price.output < 0) {
    throw new Error('价格必须是不小于 0 的数字（每百万 token）')
  }
  if (!price.currency.trim()) throw new Error('价格必须指定币种，如 CNY')
  if (price.discount) {
    parseClock(price.discount.start)
    parseClock(price.discount.end)
    if (!Number.isFinite(price.discount.rate) || price.discount.rate < 0 || price.discount.rate > 1) {
      throw new Error('折扣系数应在 0 到 1 之间（0.5 表示 5 折）')
    }
  }
}

/** 新增或替换同 (provider, model) 的价格 */
export function upsertPrice(ledger: Ledger, price: Price): Price {
  validatePrice(price)
  const index = ledger.prices.findIndex((p) => p.provider === price.provider && p.model === price.model)
  if (index >= 0) ledger.prices[index] = price
  else ledger.prices.push(price)
  return price
}

export function removePrice(ledger: Ledger, provider: string, model: string): boolean {
  const index = ledger.prices.findIndex((p) => p.provider === provider && p.model === model)
  if (index < 0) return false
  ledger.prices.splice(index, 1)
  return true
}

/** 设置预算；amount 为 0 表示取消 */
export function setBudget(ledger: Ledger, period: BudgetPeriod, amount: number, currency: Currency = 'CNY'): void {
  if (period !== 'daily' && period !== 'monthly') throw new Error('预算周期只能是 daily 或 monthly')
  if (!Number.isFinite(amount) || amount < 0) throw new Error('预算金额必须是不小于 0 的数字')
  if (amount === 0) delete ledger.budgets[period]
  else ledger.budgets[period] = { amount, currency }
}

/**
 * 默认账本。兜底价 ¥2.8 / 百万 token 沿用 TuForge 界面里一直用的估算口径，不是任何厂商的报价 ——
 * 请用 upsert_price 换成你自己的真实价格。两档夜间折扣同样来自 TuForge 内置的说法。
 */
export function defaultLedger(): Ledger {
  return {
    version: 1,
    records: [],
    budgets: {},
    prices: [
      {
        provider: 'bailian',
        model: '*',
        input: 2.8,
        output: 2.8,
        currency: 'CNY',
        discount: { start: '22:00', end: '08:00', rate: 0.5 },
        note: '兜底价；夜间 22:00–08:00 五折。请按你的套餐改成真实价格'
      },
      {
        provider: 'qianfan',
        model: '*',
        input: 2.8,
        output: 2.8,
        currency: 'CNY',
        discount: { start: '22:00', end: '08:00', rate: 0.2 },
        note: '兜底价；夜间 22:00–08:00 二折。请按你的套餐改成真实价格'
      },
      {
        provider: '*',
        model: '*',
        input: 2.8,
        output: 2.8,
        currency: 'CNY',
        note: '兜底价：和 TuForge 内置估算一致（¥2.8 / 百万 token）'
      }
    ]
  }
}
