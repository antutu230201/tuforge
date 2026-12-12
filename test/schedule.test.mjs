// 定时任务：下次运行时间、计划是否合法、人话描述。全部用本地时间构造，不受时区影响。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nextRunAt, isValidSchedule, describeSchedule, formatNextRun } from '../src/agent/schedule.ts'

const local = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi, 0, 0).getTime()
const MINUTE = 60_000
// datetime-local 输入框给的值是本地时间（没有时区后缀）。不能用 toISOString，那会变成 UTC。
const at = (ts) => {
  const d = new Date(ts)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

test('一次性：未来时间原样返回；已过期且没跑过则尽快补跑；跑过或太久则不再运行', () => {
  const now = local(2026, 12, 13, 10, 0)
  const future = local(2026, 12, 14, 9, 0)
  assert.equal(nextRunAt({ kind: 'once', at: at(future) }, now, { createdAt: now }), future)

  const recentlyMissed = local(2026, 12, 13, 8, 0)
  assert.equal(nextRunAt({ kind: 'once', at: at(recentlyMissed) }, now, { createdAt: recentlyMissed }), now, '应用关着错过了 2 小时：开机后补跑')

  const longAgo = local(2026, 12, 10, 8, 0)
  assert.equal(nextRunAt({ kind: 'once', at: at(longAgo) }, now, { createdAt: longAgo }), null, '错过超过 24 小时：不再补跑')

  const ranAt = local(2026, 12, 13, 9, 0)
  assert.equal(nextRunAt({ kind: 'once', at: at(ranAt) }, now, { createdAt: ranAt, lastRunAt: ranAt + 1000 }), null, '已经跑过：不再运行')

  assert.equal(nextRunAt({ kind: 'once', at: 'not-a-date' }, now, { createdAt: now }), null)
})

test('按分钟间隔：从创建时间或上次运行时间起算', () => {
  const created = local(2026, 12, 13, 10, 0)
  assert.equal(nextRunAt({ kind: 'interval', minutes: 30 }, created, { createdAt: created }), created + 30 * MINUTE, '第一次：创建后 30 分钟')
  const ran = created + 5 * MINUTE
  assert.equal(nextRunAt({ kind: 'interval', minutes: 30 }, ran, { createdAt: created, lastRunAt: ran }), ran + 30 * MINUTE, '之后：上次运行后 30 分钟')
  assert.equal(nextRunAt({ kind: 'interval', minutes: 30 }, ran + 90 * MINUTE, { createdAt: created, lastRunAt: ran }), ran + 90 * MINUTE, '关着错过了：现在就跑')
  assert.equal(nextRunAt({ kind: 'interval', minutes: 0 }, created, { createdAt: created }), created + MINUTE, '最小 1 分钟')
})

test('每天：今天还没到点是今天，过了就是明天', () => {
  const created = local(2026, 12, 13, 8, 0)
  assert.equal(nextRunAt({ kind: 'daily', time: '09:30' }, created, { createdAt: created }), local(2026, 12, 13, 9, 30), '早上看：今天 9:30')
  assert.equal(nextRunAt({ kind: 'daily', time: '09:30' }, local(2026, 12, 13, 23, 0), { createdAt: created, lastRunAt: local(2026, 12, 13, 9, 30, 5) }), local(2026, 12, 14, 9, 30), '今天跑过了：明天')

  // 调度是隔一段时间检查一次的：检查时通常已经过了点，今天的这一轮不能被算成明天
  const justAfter = local(2026, 12, 13, 9, 30) + 7 * 1000
  assert.equal(nextRunAt({ kind: 'daily', time: '09:30' }, justAfter, { createdAt: created }), local(2026, 12, 13, 9, 30), '刚过点 7 秒：今天这一轮还欠着（<= now，应立即补跑）')

  const createdAfterSlot = local(2026, 12, 13, 23, 0)
  assert.equal(nextRunAt({ kind: 'daily', time: '09:30' }, createdAfterSlot, { createdAt: createdAfterSlot }), local(2026, 12, 14, 9, 30), '晚上才创建：不会立刻跑，排到明天')
  assert.equal(nextRunAt({ kind: 'daily', time: '25:00' }, created, { createdAt: created }), null)
})

test('每周：找下一个匹配的星期几', () => {
  // 2026-12-13 是周日
  const created = local(2026, 12, 13, 8, 0)
  assert.equal(new Date(created).getDay(), 0)
  assert.equal(nextRunAt({ kind: 'weekly', weekday: 1, time: '09:00' }, created, { createdAt: created }), local(2026, 12, 14, 9, 0), '周一：明天')
  assert.equal(nextRunAt({ kind: 'weekly', weekday: 0, time: '09:00' }, created, { createdAt: created }), local(2026, 12, 13, 9, 0), '周日：今天还没到点')
  const sundayEvening = local(2026, 12, 13, 20, 0)
  assert.equal(nextRunAt({ kind: 'weekly', weekday: 0, time: '09:00' }, sundayEvening, { createdAt: created, lastRunAt: local(2026, 12, 13, 9, 0, 3) }), local(2026, 12, 20, 9, 0), '周日今天跑过了：下周日')
  const mondayJustAfter = local(2026, 12, 14, 9, 0) + 12 * 1000
  assert.equal(nextRunAt({ kind: 'weekly', weekday: 1, time: '09:00' }, mondayJustAfter, { createdAt: created }), local(2026, 12, 14, 9, 0), '周一刚过点：这一轮还欠着')
})

test('计划是否合法', () => {
  assert.equal(isValidSchedule({ kind: 'once', at: at(local(2026, 12, 14, 9, 0)) }), true)
  assert.equal(isValidSchedule({ kind: 'once', at: '' }), false)
  assert.equal(isValidSchedule({ kind: 'interval', minutes: 10 }), true)
  assert.equal(isValidSchedule({ kind: 'interval', minutes: 0 }), false)
  assert.equal(isValidSchedule({ kind: 'daily', time: '08:00' }), true)
  assert.equal(isValidSchedule({ kind: 'daily', time: '8时' }), false)
  assert.equal(isValidSchedule({ kind: 'weekly', weekday: 6, time: '08:00' }), true)
  assert.equal(isValidSchedule({ kind: 'weekly', weekday: 7, time: '08:00' }), false)
})

test('人话描述', () => {
  assert.equal(describeSchedule({ kind: 'once', at: at(local(2026, 12, 14, 9, 5)) }), '12 月 14 日 09:05（仅一次）')
  assert.equal(describeSchedule({ kind: 'interval', minutes: 30 }), '每 30 分钟')
  assert.equal(describeSchedule({ kind: 'daily', time: '09:00' }), '每天 09:00')
  assert.equal(describeSchedule({ kind: 'weekly', weekday: 1, time: '09:00' }), '每周一 09:00')
})

test('下次运行的相对说法', () => {
  const now = local(2026, 12, 13, 10, 0)
  assert.equal(formatNextRun(now + MINUTE, now), '即将运行')
  assert.equal(formatNextRun(now + 3 * MINUTE, now), '3 分钟后')
  assert.equal(formatNextRun(now + 2 * 60 * MINUTE, now), '2 小时后')
  assert.equal(formatNextRun(local(2026, 12, 14, 9, 30), now), '明天 09:30')
  assert.equal(formatNextRun(local(2026, 12, 20, 9, 30), now), '12-20 09:30')
  assert.equal(formatNextRun(local(2027, 1, 5, 9, 30), now), '2027-01-05 09:30')
})
