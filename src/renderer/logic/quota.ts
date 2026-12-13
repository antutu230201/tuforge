// 额度估算：总量和已用由用户在各家控制台看完手填，这里只做算术。
// 时间进度线参考 cc-switch：竖线标周期过了多少，条比竖线长就是用得比时间快。

export interface QuotaPlan {
  id: string
  /** 语言包键或用户填的名字 */
  labelKey: string
  total: number
  used: number
  /** 周期开始 / 结束（毫秒）。没有周期就两头都空 */
  periodStart?: number
  periodEnd?: number
}

export interface QuotaStatus {
  /** 已用比例 0–1（可超过 1） */
  ratio: number
  remaining: number
  remainingRatio: number
  /** 周期时间进度 0–1；没有周期为 null */
  timeRatio: number | null
  /** ok 正常 / warn 超 80% / over 用完 */
  level: 'ok' | 'warn' | 'over'
  /** 按当前速度到周期结束预计用掉多少；没周期或时间太短为 null */
  projected: number | null
}

export const QUOTA_WARN_RATIO = 0.8

export function quotaStatus(plan: QuotaPlan, now = Date.now()): QuotaStatus {
  const total = Math.max(0, plan.total)
  const used = Math.max(0, plan.used)
  const ratio = total > 0 ? used / total : 0
  const remaining = Math.max(0, total - used)
  let timeRatio: number | null = null
  let projected: number | null = null
  if (plan.periodStart && plan.periodEnd && plan.periodEnd > plan.periodStart) {
    timeRatio = Math.min(1, Math.max(0, (now - plan.periodStart) / (plan.periodEnd - plan.periodStart)))
    // 时间过了 5% 以上才估算，太早估出来全是噪声
    if (timeRatio > 0.05) projected = Math.round(used / timeRatio)
  }
  return {
    ratio,
    remaining,
    remainingRatio: total > 0 ? remaining / total : 0,
    timeRatio,
    level: ratio >= 1 ? 'over' : ratio >= QUOTA_WARN_RATIO ? 'warn' : 'ok',
    projected
  }
}

/** 默认两条：百炼月度 Credits、讯飞免费 tokens。数字是占位，用户在面板里改 */
export function defaultQuotaPlans(now = Date.now()): QuotaPlan[] {
  const month = 30 * 86_400_000
  return [
    { id: 'bailian', labelKey: 'quota.bailian', total: 45000, used: 0, periodStart: now, periodEnd: now + month },
    { id: 'xfyun', labelKey: 'quota.xfyun', total: 1_000_000_000, used: 0, periodStart: now, periodEnd: now + month }
  ]
}
