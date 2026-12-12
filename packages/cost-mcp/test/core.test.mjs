// 成本管家核心：价格匹配、记账与折扣、汇总、预算、折扣窗口。用具体数字对账。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  defaultLedger, recordUsage, findPrice, summarize, budgetStatus, discountWindow,
  discountCountdown, inDiscountWindow, parseTimeInput, formatMoney, formatDiscount,
  upsertPrice, removePrice, setBudget, dayOf, startOfDay
} from '../src/core.ts'

const local = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi, 0, 0).getTime()
/** 固定一个"现在"，让所有和当前时间有关的计算都可预期 */
const NOON = local(2026, 12, 13, 12, 0)
const at = (ms) => ({ at: ms })

test('价格匹配：先精确，再逐级放宽到 *', () => {
  const prices = [
    { provider: '*', model: '*', input: 1, output: 1, currency: 'CNY' },
    { provider: 'deepseek', model: '*', input: 2, output: 2, currency: 'CNY' },
    { provider: '*', model: 'gpt', input: 3, output: 3, currency: 'CNY' },
    { provider: 'deepseek', model: 'gpt', input: 4, output: 4, currency: 'CNY' }
  ]
  const input = (provider, model) => findPrice(prices, provider, model)?.input
  assert.equal(input('deepseek', 'gpt'), 4, '服务商和模型都精确')
  assert.equal(input('deepseek', 'other'), 2, '服务商精确优先于模型精确')
  assert.equal(input('openai', 'gpt'), 3, '模型精确')
  assert.equal(input('openai', 'other'), 1, '都不精确用兜底')
  assert.equal(input(undefined, undefined), 1, '没给服务商和模型也能落到兜底')
})

test('记账：按百万 token 计价，落在折扣时段自动打折', () => {
  const ledger = defaultLedger()
  // 默认价格：百炼 22:00–08:00 五折
  const night = recordUsage(ledger, { agent: 'tuforge', model: 'm', provider: 'bailian', promptTokens: 1e6, completionTokens: 1e6, ...at(local(2026, 12, 13, 23, 30)) })
  assert.equal(night.cost, 2.8, '(2.8 + 2.8) × 0.5')
  assert.equal(night.discounted, true)
  assert.equal(night.totalTokens, 2e6)
  assert.equal(night.day, '2026-12-13')

  const day = recordUsage(ledger, { agent: 'tuforge', model: 'm', provider: 'bailian', promptTokens: 1e6, completionTokens: 0, ...at(local(2026, 12, 13, 12, 0)) })
  assert.equal(day.cost, 2.8, '白天不打折')
  assert.equal(day.discounted, false)

  const small = recordUsage(ledger, { agent: 'x', model: 'y', promptTokens: 1234, completionTokens: 567, ...at(NOON) })
  assert.equal(small.cost, 0.005043, '1234 × 2.8 / 1e6 + 567 × 2.8 / 1e6 = 0.0050428，保留 6 位小数')
  assert.equal(small.priced, true)
})

test('记账：改了价格就用新价格；没匹配到价格按 0 计并标出来', () => {
  const ledger = { version: 1, records: [], budgets: {}, prices: [] }
  const blind = recordUsage(ledger, { agent: 'a', model: 'nope', promptTokens: 100, completionTokens: 100, ...at(NOON) })
  assert.equal(blind.cost, 0)
  assert.equal(blind.priced, false)
  upsertPrice(ledger, { provider: 'p', model: 'nope', input: 10, output: 30, currency: 'USD' })
  const priced = recordUsage(ledger, { agent: 'a', model: 'nope', provider: 'p', promptTokens: 2e6, completionTokens: 1e6, ...at(NOON) })
  assert.equal(priced.cost, 50, '2 × 10 + 1 × 30')
  assert.equal(priced.currency, 'USD')
})

test('记账：token 数不合法直接报错，不会记进账本', () => {
  const ledger = defaultLedger()
  assert.throws(() => recordUsage(ledger, { agent: 'a', model: 'm', promptTokens: -1, completionTokens: 0, ...at(NOON) }), /prompt_tokens/)
  assert.throws(() => recordUsage(ledger, { agent: 'a', model: 'm', promptTokens: NaN, completionTokens: 0, ...at(NOON) }), /prompt_tokens/)
  assert.equal(ledger.records.length, 0)
})

test('折扣时段：跨午夜、不跨午夜、起止相同', () => {
  const night = { start: '22:00', end: '08:00', rate: 0.5 }
  assert.equal(inDiscountWindow(night, local(2026, 12, 13, 23, 0)), true)
  assert.equal(inDiscountWindow(night, local(2026, 12, 13, 3, 0)), true, '凌晨也算')
  assert.equal(inDiscountWindow(night, local(2026, 12, 13, 22, 0)), true, '含开始时刻')
  assert.equal(inDiscountWindow(night, local(2026, 12, 13, 8, 0)), false, '不含结束时刻')
  assert.equal(inDiscountWindow(night, local(2026, 12, 13, 12, 0)), false)

  assert.equal(inDiscountWindow({ start: '09:00', end: '18:00', rate: 0.8 }, local(2026, 12, 13, 12, 0)), true)
  assert.equal(inDiscountWindow({ start: '09:00', end: '18:00', rate: 0.8 }, local(2026, 12, 13, 20, 0)), false)
  assert.equal(inDiscountWindow({ start: '09:00', end: '09:00', rate: 0.8 }, local(2026, 12, 13, 9, 0)), false, '起止相同等于没有折扣')
  assert.throws(() => inDiscountWindow({ start: '25:00', end: '08:00', rate: 0.5 }, NOON), /超出范围/)
  assert.throws(() => inDiscountWindow({ start: '晚上', end: '08:00', rate: 0.5 }, NOON), /HH:MM/)
})

test('折扣倒计时：在时段内看结束，不在看开始', () => {
  const night = { start: '22:00', end: '08:00', rate: 0.5 }
  const inside = discountCountdown(night, local(2026, 12, 13, 23, 30))
  assert.equal(inside.active, true)
  assert.equal(inside.minutesToEnd, 510, '23:30 → 08:00')
  assert.equal(inside.minutesToStart, 1350, '下一轮 22:00 在 22.5 小时后')

  const outside = discountCountdown(night, local(2026, 12, 13, 12, 0))
  assert.equal(outside.active, false)
  assert.equal(outside.minutesToStart, 600, '12:00 → 22:00')
})

test('折扣窗口：估算现在跑和等到夜里跑的花费', () => {
  const ledger = defaultLedger()
  const noon = discountWindow(ledger, { provider: 'bailian', model: 'm', ...at(NOON), promptTokens: 1e6, completionTokens: 1e6 })
  assert.equal(noon.hasDiscount, true)
  assert.equal(noon.active, false)
  assert.equal(noon.startsIn, 600)
  assert.equal(noon.costNow, 5.6)
  assert.equal(noon.costInWindow, 2.8)

  const inside = discountWindow(ledger, { provider: 'bailian', model: 'm', ...at(local(2026, 12, 13, 23, 0)), promptTokens: 1e6, completionTokens: 1e6 })
  assert.equal(inside.active, true)
  assert.equal(inside.costNow, 2.8)
  assert.equal(inside.costInWindow, 2.8, '已经在打折，等待不会再省')

  const plain = discountWindow(ledger, { provider: 'openai', model: 'm' })
  assert.equal(plain.hasDiscount, false)
  assert.equal(plain.active, false)
})

test('汇总：时间范围、过滤、分组，币种不相加', () => {
  const ledger = defaultLedger()
  upsertPrice(ledger, { provider: 'us', model: '*', input: 1, output: 1, currency: 'USD' })
  recordUsage(ledger, { agent: 'tuforge', model: 'a', provider: 'bailian', promptTokens: 1e6, completionTokens: 0, ...at(local(2026, 12, 12, 12, 0)) })
  recordUsage(ledger, { agent: 'tuforge', model: 'b', provider: 'bailian', promptTokens: 2e6, completionTokens: 0, ...at(local(2026, 12, 13, 12, 0)) })
  recordUsage(ledger, { agent: 'claude-code', model: 'a', provider: 'us', promptTokens: 3e6, completionTokens: 0, ...at(local(2026, 12, 13, 12, 0)) })

  const all = summarize(ledger, { groupBy: 'model' })
  assert.equal(all.records, 3)
  assert.deepEqual(all.costs, { CNY: 8.4, USD: 3 }, '¥ 和 $ 分开统计')
  assert.equal(all.promptTokens, 6e6)
  assert.deepEqual(all.groups.map((g) => [g.key, g.costs.CNY ?? 0, g.costs.USD ?? 0]), [
    ['a', 2.8, 3],
    ['b', 5.6, 0]
  ])

  const byAgent = summarize(ledger, { groupBy: 'agent', agent: 'tuforge' })
  assert.equal(byAgent.records, 2)
  assert.deepEqual(byAgent.groups.map((g) => g.key), ['tuforge'])

  const dayOnly = summarize(ledger, { from: '2026-12-13', to: '2026-12-14', groupBy: 'day' })
  assert.equal(dayOnly.records, 2, '只含 13 号这一天的本地日历日')
  assert.deepEqual(dayOnly.groups.map((g) => g.key), ['2026-12-13'])

  const none = summarize(ledger, { groupBy: 'none' })
  assert.equal(none.groups.length, 0)
})

test('汇总：没价格的记录单独计数', () => {
  const ledger = defaultLedger()
  ledger.prices = [] // 把价格表清空，就没有任何记录能匹配到价格
  recordUsage(ledger, { agent: 'a', model: 'm', promptTokens: 10, completionTokens: 10, ...at(NOON) })
  recordUsage(ledger, { agent: 'a', model: 'n', promptTokens: 10, completionTokens: 10, ...at(NOON) })
  const summary = summarize(ledger)
  assert.equal(summary.unpriced, 2)
  assert.equal(summary.records, 2)
  assert.deepEqual(summary.costs, { CNY: 0 }, '没价格按 0 计，币种记作 CNY')
})

test('预算：每日和每月各自统计，给出用量和重置时间', () => {
  const ledger = defaultLedger()
  setBudget(ledger, 'daily', 5)
  setBudget(ledger, 'monthly', 100)
  recordUsage(ledger, { agent: 'a', model: 'm', promptTokens: 1e6, completionTokens: 0, ...at(local(2026, 12, 13, 10, 0)) })
  recordUsage(ledger, { agent: 'a', model: 'm', promptTokens: 1e6, completionTokens: 0, ...at(local(2026, 12, 12, 10, 0)) })
  recordUsage(ledger, { agent: 'a', model: 'm', promptTokens: 20e6, completionTokens: 0, ...at(local(2026, 11, 20, 10, 0)) })

  const status = budgetStatus(ledger, local(2026, 12, 13, 12, 0))
  assert.deepEqual(
    status.map((b) => [b.period, b.spent, b.remaining, b.level]),
    [
      ['daily', 2.8, 2.2, 'ok'],
      ['monthly', 5.6, 94.4, 'ok']
    ],
    '每天 ¥2.8（只算今天）；每月 ¥5.6（12 月两天，11 月的不算）'
  )
  // getMonth() 从 0 起：11 就是 12 月
  const dailyReset = new Date(status[0].resetsAt)
  assert.equal(dayOf(dailyReset.getTime()), '2026-12-14', '每天预算在次日重置')
  assert.equal(dailyReset.getHours(), 0)
  const monthlyReset = new Date(status[1].resetsAt)
  assert.equal(dayOf(monthlyReset.getTime()), '2027-01-01', '每月预算在下月 1 日重置（12 月 → 次年 1 月）')
  assert.equal(monthlyReset.getHours(), 0)

  recordUsage(ledger, { agent: 'a', model: 'm', promptTokens: 5e5, completionTokens: 0, ...at(local(2026, 12, 13, 13, 0)) })
  assert.equal(budgetStatus(ledger, local(2026, 12, 13, 14, 0))[0].level, 'warn', '今天用到 ¥4.20 / 5（84%）：提醒')
  recordUsage(ledger, { agent: 'a', model: 'm', promptTokens: 1e6, completionTokens: 0, ...at(local(2026, 12, 13, 15, 0)) })
  assert.equal(budgetStatus(ledger, local(2026, 12, 13, 16, 0))[0].level, 'exceeded', '今天用到 ¥7 / 5：超支')

  setBudget(ledger, 'daily', 0)
  assert.deepEqual(budgetStatus(ledger, NOON).map((b) => b.period), ['monthly'], '金额传 0 表示取消')
})

test('价格表的增删改和校验', () => {
  const ledger = defaultLedger()
  upsertPrice(ledger, { provider: 'x', model: 'y', input: 1, output: 2, currency: 'CNY' })
  upsertPrice(ledger, { provider: 'x', model: 'y', input: 9, output: 9, currency: 'CNY' })
  assert.equal(ledger.prices.filter((p) => p.provider === 'x').length, 1, '同一个 (服务商, 模型) 被替换而不是追加')
  assert.equal(findPrice(ledger.prices, 'x', 'y').input, 9)
  assert.equal(removePrice(ledger, 'x', 'y'), true)
  assert.equal(removePrice(ledger, 'x', 'y'), false)

  assert.throws(() => upsertPrice(ledger, { provider: 'x', model: 'y', input: -1, output: 2, currency: 'CNY' }), /不小于 0/)
  assert.throws(() => upsertPrice(ledger, { provider: 'x', model: 'y', input: 1, output: 2, currency: 'CNY', discount: { start: '22:00', end: '08:00', rate: 1.5 } }), /0 到 1/)
  assert.throws(() => upsertPrice(ledger, { provider: '', model: 'y', input: 1, output: 2, currency: 'CNY' }), /provider/)
  assert.throws(() => setBudget(ledger, 'weekly', 1), /daily 或 monthly/)
  assert.throws(() => setBudget(ledger, 'daily', -3), /不小于 0/)
})

test('时间与展示', () => {
  const midnight = parseTimeInput('2026-12-13')
  assert.equal(new Date(midnight).getHours(), 0, "'YYYY-MM-DD' 按本地零点算")
  assert.equal(new Date(midnight).getDate(), 13)
  assert.equal(dayOf(local(2026, 1, 5, 13, 30)), '2026-01-05')
  assert.equal(startOfDay(local(2026, 1, 5, 13, 30)), local(2026, 1, 5))

  assert.equal(formatMoney(2.8, 'CNY'), '¥2.80')
  assert.equal(formatMoney(0.0050428, 'CNY'), '¥0.0050', '小额多留两位')
  assert.equal(formatMoney(1234.5, 'USD'), '$1,234.50')
  assert.equal(formatMoney(3, 'EUR'), '€3.00')
  assert.equal(formatMoney(3, 'XYZ'), '3.00 XYZ', '不认识的币种原样显示')

  assert.equal(formatDiscount(0.5), '5 折')
  assert.equal(formatDiscount(0.2), '2 折')
  assert.equal(formatDiscount(0.85), '85%')
  assert.equal(formatDiscount(0), '免费')
})
