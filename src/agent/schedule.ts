// 定时任务的纯函数：算下次运行时间、把计划说成人话。不依赖 electron，方便测试。
import type { Schedule } from '../shared/types'

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const WEEKDAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
const WEEKDAY_NAMES_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** 界面语言。引擎层不 import 界面层，这里只认这两个值；文案和渲染层语言包的 schedule.* 保持一致 */
export type ScheduleLanguage = 'zh' | 'en'

function parseTime(time: string): { hour: number; minute: number } | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(time.trim())
  if (!m) return null
  const hour = Number(m[1])
  const minute = Number(m[2])
  if (hour > 23 || minute > 59) return null
  return { hour, minute }
}

const pad = (n: number): string => String(n).padStart(2, '0')

function formatClock(ts: number): string {
  const d = new Date(ts)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export interface ScheduleState {
  createdAt: number
  lastRunAt?: number
}

/**
 * 下次运行的时间戳；不会再运行返回 null（一次性任务已跑过或错过太久，或计划不合法）。
 * 返回值 <= now 表示"现在就该跑"：应用关着错过了一轮，下次检查时会补跑。
 */
export function nextRunAt(schedule: Schedule, now: number, state: ScheduleState): number | null {
  switch (schedule.kind) {
    case 'once': {
      const at = new Date(schedule.at).getTime()
      if (Number.isNaN(at)) return null
      if (at > now) return at
      if ((state.lastRunAt ?? 0) >= at) return null // 已经跑过
      return now - at <= 24 * 60 * MINUTE ? now : null // 错过了：24 小时内补跑，更久就放弃
    }
    case 'interval': {
      const period = Math.max(1, schedule.minutes) * MINUTE
      const next = (state.lastRunAt ?? state.createdAt) + period
      return next <= now ? now : next
    }
    case 'daily':
    case 'weekly': {
      const time = parseTime(schedule.time)
      if (!time) return null
      const weekday = schedule.kind === 'weekly' ? schedule.weekday : null
      const period = (weekday === null ? 1 : 7) * DAY
      /** base 所在周期的那个时刻（每天的 time 点，或每周 weekday 的 time 点） */
      const slotOf = (base: number): number => {
        const d = new Date(base)
        d.setHours(time.hour, time.minute, 0, 0)
        if (weekday !== null) d.setDate(d.getDate() - ((d.getDay() - weekday + 7) % 7))
        return d.getTime()
      }
      // 调度是隔一段时间检查一次的，检查时多半已经过了点：先取"最近一个应运行的时刻"，它很可能就在刚才
      let slot = slotOf(now)
      if (slot > now) slot -= period
      const anchor = Math.max(state.lastRunAt ?? 0, state.createdAt)
      // 这一轮已经跑过（或是创建之后才开始算），就排到下一轮；否则这一轮还欠着，现在就跑
      return anchor >= slot ? slot + period : slot
    }
  }
}

/** 计划是否合法（界面提交前和加载旧数据时都要查） */
export function isValidSchedule(schedule: Schedule): boolean {
  // 数据是从磁盘读回来的，可能缺字段：不能抛错，否则一条坏数据会连累整份文件
  if (!schedule || typeof schedule !== 'object') return false
  switch (schedule.kind) {
    case 'once':
      return !Number.isNaN(new Date(schedule.at).getTime())
    case 'interval':
      return Number.isFinite(schedule.minutes) && schedule.minutes >= 1
    case 'daily':
      return parseTime(schedule.time) !== null
    case 'weekly':
      return parseTime(schedule.time) !== null && schedule.weekday >= 0 && schedule.weekday <= 6
  }
}

/** 把计划说成人话："每 30 分钟" "每天 09:00" "每周一 09:00" "12 月 14 日 09:00（仅一次）" */
export function describeSchedule(schedule: Schedule, lang: ScheduleLanguage = 'zh'): string {
  switch (schedule.kind) {
    case 'once': {
      const d = new Date(schedule.at)
      if (Number.isNaN(d.getTime())) return lang === 'en' ? 'Invalid time' : '时间无效'
      return lang === 'en'
        ? `${d.getMonth() + 1}/${d.getDate()} ${formatClock(d.getTime())} (once)`
        : `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${formatClock(d.getTime())}（仅一次）`
    }
    case 'interval':
      return lang === 'en' ? `Every ${Math.max(1, schedule.minutes)} minutes` : `每 ${Math.max(1, schedule.minutes)} 分钟`
    case 'daily':
      return lang === 'en' ? `Daily at ${schedule.time}` : `每天 ${schedule.time}`
    case 'weekly':
      return lang === 'en'
        ? `Every ${WEEKDAY_NAMES_EN[schedule.weekday] ?? 'weekday?'} at ${schedule.time}`
        : `每${WEEKDAY_NAMES[schedule.weekday] ?? '周?'} ${schedule.time}`
  }
}

/** 下次运行的相对说法："3 分钟后" "2 小时后" "明天 09:00" "12-15 09:00" */
export function formatNextRun(ts: number, now = Date.now(), lang: ScheduleLanguage = 'zh'): string {
  const diff = ts - now
  if (diff <= MINUTE) return lang === 'en' ? 'Running soon' : '即将运行'
  if (diff < 60 * MINUTE) return lang === 'en' ? `in ${Math.round(diff / MINUTE)} min` : `${Math.round(diff / MINUTE)} 分钟后`
  if (diff < 12 * 60 * MINUTE) return lang === 'en' ? `in ${Math.floor(diff / (60 * MINUTE))} h` : `${Math.floor(diff / (60 * MINUTE))} 小时后`
  const d = new Date(ts)
  const tomorrow = new Date(now)
  tomorrow.setDate(tomorrow.getDate() + 1)
  if (d.toDateString() === tomorrow.toDateString()) return lang === 'en' ? `Tomorrow ${formatClock(ts)}` : `明天 ${formatClock(ts)}`
  if (d.getFullYear() === new Date(now).getFullYear()) return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${formatClock(ts)}`
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${formatClock(ts)}`
}
