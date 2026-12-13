// 成本面板：近 7 天的用量和花费、预算、夜间折扣时段、成本管家 MCP。
import { useCallback, useEffect, useState } from 'react'
import { Brain, CircleAlert, Wallet } from 'lucide-react'
import type { BudgetStatus, DiscountWindowInfo } from '../../../packages/cost-mcp/src/core'
import type { CostDay } from '../../shared/types'
import { api, errorMessage } from '../api'
import { formatMoney, formatTokens } from '../logic/format'
import { PanelShell } from './PanelShell'
import { useI18n, type StringKey, type Translator } from '../i18n'
import type { Prefs } from '../prefs'
import { quotaStatus, type QuotaPlan } from '../logic/quota'

type ToastLevel = 'info' | 'success' | 'error'

interface Summary {
  days: CostDay[]
  tokens: number
  costs: Record<string, number>
  budget: BudgetStatus[]
  discount: DiscountWindowInfo | null
}

const DAYS = 7

const minutesText = (minutes: number, t: Translator): string =>
  minutes < 60
    ? t('cost.minutes', { count: minutes })
    : minutes % 60
      ? t('cost.hoursMinutes', { hours: Math.floor(minutes / 60), minutes: minutes % 60 })
      : t('cost.hours', { count: Math.floor(minutes / 60) })

/** 夜间折扣：现在是几点、还差多久。每分钟刷新 */
function useClock(active: boolean): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => setNow(new Date()), 60_000)
    return () => clearInterval(timer)
  }, [active])
  return now
}

function DiscountCard({ discount }: { discount: DiscountWindowInfo | null }): React.JSX.Element {
  const { t } = useI18n()
  const now = useClock(true)
  if (discount) {
    const rate = discount.rate ?? 1
    return (
      <div className="cost-discount" data-testid="cost-discount">
        <Brain size={15} />
        <div>
          <b>{discount.active ? t('cost.discountNow') : t('cost.discountWindow')}</b>
          <p>
            {t('cost.discountRate', { rate: rate === 1 ? t('cost.fullPrice') : `${Math.round(rate * 100)}%` })}
            {discount.active
              ? t('cost.discountEndsIn', { duration: minutesText(discount.endsIn ?? 0, t) })
              : discount.startsIn !== undefined ? t('cost.discountStartsIn', { duration: minutesText(discount.startsIn, t) }) : ''}
          </p>
          <p className="cost-muted">{t('cost.nightQueueHint')}</p>
        </div>
      </div>
    )
  }
  const hour = now.getHours()
  return (
    <div className="cost-discount" data-testid="cost-discount">
      <Brain size={15} />
      <div>
        <b>{hour >= 22 || hour < 8 ? t('cost.discountNowRange') : t('cost.discountRange')}</b>
        <p>{t('cost.discountFallback')}</p>
      </div>
    </div>
  )
}

export function CostPanel({ onClose, onToast, prefs, onUpdatePrefs }: { onClose: () => void; onToast: (message: string, level?: ToastLevel) => void; prefs: Prefs; onUpdatePrefs: (patch: Partial<Prefs>) => void }): React.JSX.Element {
  const { lang, t } = useI18n()
  const [summary, setSummary] = useState<Summary | null>(null)
  const [failed, setFailed] = useState<string | null>(null)

  const load = useCallback(async (): Promise<void> => {
    try {
      setSummary(await api().costSummary(DAYS))
      setFailed(null)
    } catch (err) {
      setFailed(errorMessage(err))
    }
  }, [])

  useEffect(() => {
    void load()
    // 每跑完一轮重新算
    let timer: number | null = null
    const unsubscribe = api().onChatEvent((event) => {
      if (event.type !== 'usage' || timer !== null) return
      timer = window.setTimeout(() => { timer = null; void load() }, 800)
    })
    return () => {
      unsubscribe()
      if (timer !== null) clearTimeout(timer)
    }
  }, [load])

  const days = summary?.days ?? []
  const max = Math.max(0, ...days.map((day) => day.costs.CNY ?? 0))
  const total = Object.values(summary?.costs ?? {}).reduce((sum, amount) => sum + amount, 0)
  const currency = Object.keys(summary?.costs ?? {})[0] ?? 'CNY'
  const hasData = (summary?.tokens ?? 0) > 0 || total > 0

  const installMcp = async (): Promise<void> => {
    try {
      const result = await api().installCostMcp()
      onToast(result.added ? t('common.costButlerAdded') : t('common.costButlerAlready'), 'success')
    } catch (err) {
      onToast(errorMessage(err), 'error')
    }
  }

  return (
    <PanelShell title={t('cost.title')} onClose={onClose}>
      {failed && <div className="panel-error"><CircleAlert size={14} />{failed}</div>}
      {!summary && !failed && <div className="panel-empty">{t('cost.loadingLedger')}</div>}
      {summary && !hasData && (
        <div className="panel-empty" data-testid="cost-empty">
          {t('cost.empty')}
        </div>
      )}
      {summary && hasData && (
        <>
          <div className="cost-total">
            <div><span className="cost-label">{t('cost.tokensDays', { days: DAYS })}</span><b>{formatTokens(summary.tokens, lang)} tokens</b></div>
            <div><span className="cost-label">{t('cost.costDays', { days: DAYS })}</span><b>{formatMoney(total, currency)}</b></div>
          </div>
          <div className="cost-chart" data-testid="cost-chart" role="img" aria-label={t('cost.chartLabel', { days: DAYS })}>
            {days.map((day) => (
              <div key={day.day} className="cost-bar-col" title={t('cost.dayTitle', { day: day.day, tokens: formatTokens(day.tokens, lang), amount: formatMoney(day.costs.CNY ?? 0) })}>
                <span className="cost-bar-amount">{day.costs.CNY ? formatMoney(day.costs.CNY) : ''}</span>
                <span className={`cost-bar ${day.costs.CNY ? '' : 'cost-bar-empty'}`} style={{ height: `${max ? Math.max(6, ((day.costs.CNY ?? 0) / max) * 100) : 6}%` }} />
                <span className="cost-bar-day">{day.day.slice(5)}</span>
              </div>
            ))}
          </div>
          <div className="section-title"><span>{t('cost.budget')}</span></div>
          {summary.budget.length === 0 && <p className="cost-muted">{t('cost.noBudget')}</p>}
          {summary.budget.map((item) => (
            <div key={item.period} className="budget" data-testid={`budget-${item.period}`}>
              <div className="budget-head">
                <span>{item.period === 'daily' ? t('cost.budgetDaily') : t('cost.budgetMonthly')} {formatMoney(item.amount, item.currency)}</span>
                <span className={item.level === 'exceeded' ? 'budget-over' : ''}>{t('cost.budgetSpent', { amount: formatMoney(item.spent, item.currency), percent: Math.round(item.ratio * 100) })}</span>
              </div>
              <div className="budget-bar"><span className={`budget-fill budget-${item.level}`} style={{ width: `${Math.min(100, item.ratio * 100)}%` }} /></div>
            </div>
          ))}
        </>
      )}
      <div className="section-title"><span>{t('quota.title')}</span></div>
      <QuotaSection prefs={prefs} onUpdatePrefs={onUpdatePrefs} />
      <div className="section-title"><span>{t('cost.nightDiscount')}</span></div>
      <DiscountCard discount={summary?.discount ?? null} />
      <div className="section-title"><span>{t('common.costButler')}</span></div>
      <p className="cost-muted">
        {t('cost.butlerBodyBefore')}<code>npx</code>{t('cost.butlerBodyAfter')}
      </p>
      <button type="button" className="btn" data-testid="cost-install-mcp" onClick={() => { void installMcp() }}>
        <Wallet size={14} />{t('common.costButlerToMcp')}
      </button>
    </PanelShell>
  )
}

/** 额度：手填总量/已用，进度条 + 时间进度竖线，超 80% 提醒 */
function QuotaSection({ prefs, onUpdatePrefs }: { prefs: Prefs; onUpdatePrefs: (patch: Partial<Prefs>) => void }): React.JSX.Element {
  const { lang, t } = useI18n()
  const update = (id: string, patch: Partial<QuotaPlan>): void => {
    onUpdatePrefs({ quotaPlans: prefs.quotaPlans.map((plan) => (plan.id === id ? { ...plan, ...patch } : plan)) })
  }
  const num = (value: string): number => Math.max(0, Number(value.replace(/[^\d.]/g, '')) || 0)
  return (
    <div data-testid="quota-section">
      <p className="cost-muted">{t('quota.hint')}</p>
      {prefs.quotaPlans.map((plan) => {
        const status = quotaStatus(plan)
        const label = plan.labelKey.startsWith('quota.') ? t(plan.labelKey as StringKey) : plan.labelKey
        return (
          <div key={plan.id} className="quota" data-testid={`quota-${plan.id}`}>
            <div className="budget-head">
              <span>{label}</span>
              <span className={status.level !== 'ok' ? 'budget-over' : ''}>
                {t('quota.usedPercent', { percent: Math.round(status.ratio * 100) })} · {t('quota.remaining', { amount: formatTokens(status.remaining, lang), percent: Math.round(status.remainingRatio * 100) })}
              </span>
            </div>
            <div className="quota-bar">
              <span className={`budget-fill budget-${status.level === 'ok' ? 'ok' : status.level === 'warn' ? 'warn' : 'exceeded'}`}
                style={{ width: `${Math.min(100, status.ratio * 100)}%` }} />
              {status.timeRatio !== null && (
                <span className="quota-time-line" style={{ left: `${status.timeRatio * 100}%` }}
                  title={t('quota.timePercent', { percent: Math.round(status.timeRatio * 100) })} />
              )}
            </div>
            {status.level !== 'ok' && <p className="quota-warn" data-testid={`quota-warn-${plan.id}`}>{t('quota.warn')}</p>}
            <div className="quota-fields">
              <label>{t('quota.total')}
                <input data-testid={`quota-total-${plan.id}`} inputMode="numeric" defaultValue={plan.total} key={`t${plan.total}`}
                  onBlur={(e) => update(plan.id, { total: num(e.target.value) })} />
              </label>
              <label>{t('quota.used')}
                <input data-testid={`quota-used-${plan.id}`} inputMode="numeric" defaultValue={plan.used} key={`u${plan.used}`}
                  onBlur={(e) => update(plan.id, { used: num(e.target.value) })} />
              </label>
              <label>{t('quota.periodEnd')}
                <input data-testid={`quota-end-${plan.id}`} type="date"
                  defaultValue={plan.periodEnd ? new Date(plan.periodEnd).toISOString().slice(0, 10) : ''}
                  onChange={(e) => {
                    const end = e.target.value ? new Date(`${e.target.value}T23:59:59`).getTime() : undefined
                    update(plan.id, { periodEnd: end, periodStart: plan.periodStart ?? Date.now() })
                  }} />
              </label>
            </div>
          </div>
        )
      })}
    </div>
  )
}
