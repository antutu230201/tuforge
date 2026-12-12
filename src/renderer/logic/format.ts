// 界面上的各种格式化：时间、时长、数字、路径

const pad = (n: number): string => String(n).padStart(2, '0')

/** "12:05" / "昨天 18:40" / "12-03 09:00" / "2025-12-03" */
export function formatTime(ts: number, now = Date.now()): string {
  const d = new Date(ts)
  const clock = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  const day = (base: Date): number =>
    new Date(base.getFullYear(), base.getMonth(), base.getDate()).getTime()
  const diff = (day(new Date(now)) - day(d)) / 86_400_000
  if (diff === 0) return clock
  if (diff === 1) return `昨天 ${clock}`
  if (diff > 1 && diff < 7) return `${WEEKDAY_SHORT[d.getDay()]} ${clock}`
  if (d.getFullYear() === new Date(now).getFullYear()) return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${clock}`
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

const WEEKDAY_SHORT = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

/** 运行了多久："0:05" "12:34" "1:02:03" */
export function formatElapsed(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  return h ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`
}

/** 多久之前 / 多久之后："刚刚" "5 分钟前" "3 分钟后" */
export function formatAgo(ts: number, now = Date.now()): string {
  const diff = ts - now
  const abs = Math.abs(diff)
  const suffix = diff < 0 ? '前' : '后'
  if (abs < 60_000) return diff < 0 ? '刚刚' : '不到 1 分钟后'
  if (abs < 3_600_000) return `${Math.round(abs / 60_000)} 分钟${suffix}`
  if (abs < 86_400_000) return `${Math.floor(abs / 3_600_000)} 小时${suffix}`
  return `${Math.round(abs / 86_400_000)} 天${suffix}`
}

/** 1234 → "1,234"；大数换成 "12.3 万" */
export function formatTokens(n: number): string {
  if (n >= 100_000) return `${(n / 10_000).toFixed(1).replace(/\.0$/, '')} 万`
  return Math.round(n).toLocaleString('en-US')
}

/** 金额：很小的也保留 4 位小数，别显示成 0 */
export function formatMoney(amount: number, currency = 'CNY'): string {
  const symbol = currency === 'CNY' ? '¥' : currency === 'USD' ? '$' : `${currency} `
  if (amount === 0) return `${symbol}0`
  return amount < 0.01 ? `${symbol}${amount.toFixed(4)}` : `${symbol}${amount.toFixed(2)}`
}

/** 路径的最后一段 */
export const basename = (path: string): string => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? path

/** 中间太长的路径省略掉：C:\Users\xx\…\project */
export function shortenPath(path: string, max = 46): string {
  if (path.length <= max) return path
  const sep = path.includes('\\') ? '\\' : '/'
  const parts = path.split(/[\\/]/).filter(Boolean)
  // POSIX 绝对路径开头的 / 在 split 之后要补回来
  const root = path.startsWith('/') ? '/' : ''
  if (parts.length <= 2) return `${root}…${path.slice(-max + 1)}`
  return `${root}${parts[0]}${sep}…${sep}${parts.slice(-2).join(sep)}`
}

/** 数字变化时用的中文量词友好显示 */
export const plural = (n: number, unit: string): string => `${n.toLocaleString('en-US')} ${unit}`

/** 一轮运行的耗时（秒），还没结束就按 now 算 */
export function elapsedOf(startedAt: number | undefined, endedAt: number | undefined, now = Date.now()): number {
  if (!startedAt) return 0
  return Math.max(0, ((endedAt ?? now) - startedAt) / 1000)
}
