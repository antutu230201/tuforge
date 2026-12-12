// 成本面板：近 7 天的用量和花费、预算、夜间折扣时段、成本管家 MCP。
import { useCallback, useEffect, useState } from 'react'
import { Brain, CircleAlert, Wallet } from 'lucide-react'
import type { BudgetStatus, DiscountWindowInfo } from '../../../packages/cost-mcp/src/core'
import type { CostDay } from '../../shared/types'
import { api, errorMessage } from '../api'
import { formatMoney, formatTokens } from '../logic/format'
import { PanelShell } from './PanelShell'

type ToastLevel = 'info' | 'success' | 'error'

interface Summary {
  days: CostDay[]
  tokens: number
  costs: Record<string, number>
  budget: BudgetStatus[]
  discount: DiscountWindowInfo | null
}

const DAYS = 7

const minutesText = (minutes: number): string =>
  minutes < 60 ? `${minutes} 分钟` : `${Math.floor(minutes / 60)} 小时${minutes % 60 ? ` ${minutes % 60} 分钟` : ''}`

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
  const now = useClock(true)
  if (discount) {
    const rate = discount.rate ?? 1
    return (
      <div className="cost-discount" data-testid="cost-discount">
        <Brain size={15} />
        <div>
          <b>{discount.active ? '现在就是折扣时段' : '夜间折扣时段'}</b>
          <p>
            当前模型在折扣时段按 {rate === 1 ? '原价' : `${Math.round(rate * 100)}%`} 计价。
            {discount.active
              ? ` 还剩${minutesText(discount.endsIn ?? 0)}。`
              : discount.startsIn !== undefined ? ` ${minutesText(discount.startsIn)}后开始。` : ''}
          </p>
          <p className="cost-muted">打开输入框下面的"夜间排队"，不在折扣时段的消息会先攒着，到点自动发。</p>
        </div>
      </div>
    )
  }
  const hour = now.getHours()
  return (
    <div className="cost-discount" data-testid="cost-discount">
      <Brain size={15} />
      <div>
        <b>{hour >= 22 || hour < 8 ? '现在是夜间折扣时段（22:00–08:00）' : '夜间折扣时段 22:00–08:00'}</b>
        <p>账本里还没有当前模型的折扣配置，先按老规矩算：百炼 22:00–08:00 五折、千帆二折。让成本管家给这个模型配上价格和折扣后，这里会显示准确的倒计时。</p>
      </div>
    </div>
  )
}

export function CostPanel({ onClose, onToast }: { onClose: () => void; onToast: (message: string, level?: ToastLevel) => void }): React.JSX.Element {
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
      onToast(result.added ? '已把成本管家加到 MCP，新开的任务里 Agent 就能查账了' : '成本管家之前就已经加过了', 'success')
    } catch (err) {
      onToast(errorMessage(err), 'error')
    }
  }

  return (
    <PanelShell title="用量与花费" onClose={onClose}>
      {failed && <div className="panel-error"><CircleAlert size={14} />{failed}</div>}
      {!summary && !failed && <div className="panel-empty">正在读取账本…</div>}
      {summary && !hasData && (
        <div className="panel-empty" data-testid="cost-empty">
          还没有记账。离线演示模式不记账；填入 API Key 跑一个真实任务之后，这里就有每天的用量和花费了。
        </div>
      )}
      {summary && hasData && (
        <>
          <div className="cost-total">
            <div><span className="cost-label">近 {DAYS} 天用量</span><b>{formatTokens(summary.tokens)} tokens</b></div>
            <div><span className="cost-label">近 {DAYS} 天花费</span><b>{formatMoney(total, currency)}</b></div>
          </div>
          <div className="cost-chart" data-testid="cost-chart" role="img" aria-label={`近 ${DAYS} 天每日花费`}>
            {days.map((day) => (
              <div key={day.day} className="cost-bar-col" title={`${day.day}：${formatTokens(day.tokens)} tokens · ${formatMoney(day.costs.CNY ?? 0)}`}>
                <span className="cost-bar-amount">{day.costs.CNY ? formatMoney(day.costs.CNY) : ''}</span>
                <span className={`cost-bar ${day.costs.CNY ? '' : 'cost-bar-empty'}`} style={{ height: `${max ? Math.max(6, ((day.costs.CNY ?? 0) / max) * 100) : 6}%` }} />
                <span className="cost-bar-day">{day.day.slice(5)}</span>
              </div>
            ))}
          </div>
          <div className="section-title"><span>预算</span></div>
          {summary.budget.length === 0 && <p className="cost-muted">还没设预算。把成本管家加到 MCP 之后，对 Agent 说"每天预算 5 块钱"就能设。</p>}
          {summary.budget.map((item) => (
            <div key={item.period} className="budget" data-testid={`budget-${item.period}`}>
              <div className="budget-head">
                <span>{item.period === 'daily' ? '每天' : '每月'} {formatMoney(item.amount, item.currency)}</span>
                <span className={item.level === 'exceeded' ? 'budget-over' : ''}>已用 {formatMoney(item.spent, item.currency)}（{Math.round(item.ratio * 100)}%）</span>
              </div>
              <div className="budget-bar"><span className={`budget-fill budget-${item.level}`} style={{ width: `${Math.min(100, item.ratio * 100)}%` }} /></div>
            </div>
          ))}
        </>
      )}
      <div className="section-title"><span>夜间折扣</span></div>
      <DiscountCard discount={summary?.discount ?? null} />
      <div className="section-title"><span>成本管家</span></div>
      <p className="cost-muted">
        Agent 每跑一轮都会把用量记进本地账本（按模型价格和折扣时段计价）。把成本管家加到 MCP 之后，对话里的 Agent 也能查账、设预算，
        比如问它"这周花了多少""给 deepseek-chat 配上价格"。安装需要本机能运行 <code>npx</code>。
      </p>
      <button type="button" className="btn" data-testid="cost-install-mcp" onClick={() => { void installMcp() }}>
        <Wallet size={14} />把成本管家加到 MCP
      </button>
    </PanelShell>
  )
}
