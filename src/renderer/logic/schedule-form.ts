// 定时任务表单 <-> 计划（Schedule）。表单里的值都是字符串，方便直接绑到输入框上。

import type { Schedule } from '../../shared/types'
import { t, type Language } from '../i18n'
import { weekdaysFor } from './format'

export interface ScheduleForm {
  kind: Schedule['kind']
  /** <input type="datetime-local"> 的值：2026-12-14T09:00 */
  once: string
  minutes: string
  /** HH:MM */
  time: string
  /** 0–6，周日是 0 */
  weekday: string
}

const pad = (n: number): string => String(n).padStart(2, '0')

/** 本地时间的 datetime-local 值 */
export function toLocalInput(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 把表单值变成本地时间戳；不是合法日期返回 NaN */
export function fromLocalInput(value: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value.trim())
  if (!m) return NaN
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), 0, 0)
  // 比如把 2 月 30 日写成日期：Date 会顺延成 3 月，说明输入本身不合法
  const valid = d.getFullYear() === Number(m[1]) && d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3])
  return valid ? d.getTime() : NaN
}

export function emptyForm(now = Date.now()): ScheduleForm {
  // 默认值：明天上午 9:00 的每日任务
  const d = new Date(now)
  d.setDate(d.getDate() + 1)
  d.setHours(9, 0, 0, 0)
  return { kind: 'daily', once: toLocalInput(d.getTime()), minutes: '30', time: '09:00', weekday: '1' }
}

export function formFromSchedule(schedule: Schedule): ScheduleForm {
  const form = emptyForm()
  switch (schedule.kind) {
    case 'once':
      return { ...form, kind: 'once', once: toLocalInput(new Date(schedule.at).getTime()) }
    case 'interval':
      return { ...form, kind: 'interval', minutes: String(schedule.minutes) }
    case 'daily':
      return { ...form, kind: 'daily', time: schedule.time }
    case 'weekly':
      return { ...form, kind: 'weekly', weekday: String(schedule.weekday), time: schedule.time }
  }
}

/** 表单 → 计划。有问题时返回一句能照着改的提示 */
export function scheduleFromForm(form: ScheduleForm, now = Date.now(), lang: Language = 'zh'): { schedule: Schedule } | { error: string } {
  switch (form.kind) {
    case 'once': {
      const at = fromLocalInput(form.once)
      if (Number.isNaN(at)) return { error: t(lang, 'schedule.errorDate') }
      if (at <= now) return { error: t(lang, 'schedule.errorPast') }
      // 存成本地时间（和输入框的值一致）：按几点几分理解，不受时区写法影响
      return { schedule: { kind: 'once', at: form.once.trim() } }
    }
    case 'interval': {
      const minutes = Math.floor(Number(form.minutes))
      if (!Number.isFinite(minutes) || minutes < 1) return { error: t(lang, 'schedule.errorIntervalMin') }
      if (minutes > 24 * 60) return { error: t(lang, 'schedule.errorIntervalMax') }
      return { schedule: { kind: 'interval', minutes } }
    }
    case 'daily':
    case 'weekly': {
      // 9:5 也认，存的时候补成 09:05
      const time = form.time.trim()
      if (!/^([01]?\d|2[0-3]):([0-5]?\d)$/.test(time)) return { error: t(lang, 'schedule.errorTimeFormat') }
      const [hour, minute] = time.split(':').map((part) => part.padStart(2, '0'))
      if (form.kind === 'daily') return { schedule: { kind: 'daily', time: `${hour}:${minute}` } }
      const weekdayText = form.weekday.trim()
      // Number('') 是 0（周日），所以空值要先挡掉
      const weekday = weekdayText === '' ? NaN : Number(weekdayText)
      if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) return { error: t(lang, 'schedule.errorWeekday') }
      return { schedule: { kind: 'weekly', weekday, time: `${hour}:${minute}` } }
    }
  }
}

export const WEEKDAYS = weekdaysFor('zh')
export { weekdaysFor }
