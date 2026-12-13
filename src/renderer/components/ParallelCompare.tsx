// 并行对比：同一任务派给多个模型后，各方案的改动/token/耗时并排看，选一个合并。
import { Columns3, GitMerge } from 'lucide-react'
import type { ThreadData } from '../logic/threads'
import { parallelEntry, parallelSiblings } from '../logic/parallel'
import { formatTokens } from '../logic/format'
import { useI18n } from '../i18n'

export function ParallelCompare({ threads, active, onSelect, onMerge }: {
  threads: ThreadData[]
  active: ThreadData
  onSelect: (sessionId: string) => void
  onMerge: (sessionId: string) => void
}): React.JSX.Element | null {
  const { lang, t } = useI18n()
  const siblings = parallelSiblings(threads, active)
  if (siblings.length < 2) return null
  return (
    <section className="parallel-compare" data-testid="parallel-compare" aria-label={t('parallel.compareTitle')}>
      <div className="parallel-head"><Columns3 size={14} /><b>{t('parallel.compareTitle')}</b></div>
      <div className="parallel-cards">
        {siblings.map((thread) => {
          const entry = parallelEntry(thread)
          const done = entry.status === 'done'
          return (
            <article key={thread.id} className={`parallel-card ${thread.id === active.id ? 'parallel-card-active' : ''}`}
              data-testid="parallel-card" data-session-id={thread.id}>
              <div className="parallel-model">{entry.model || thread.title}</div>
              <div className="parallel-meta">
                <span>{entry.status === 'idle' ? '—' : t(`status.${entry.status}` as 'status.running')}</span>
                <span>{t('parallel.files', { count: entry.files.length })}</span>
                <span>{t('parallel.tokens', { count: formatTokens(entry.tokens, lang) })}</span>
                {entry.seconds !== null && <span>{t('parallel.seconds', { count: entry.seconds })}</span>}
              </div>
              {entry.files.length > 0 && <div className="parallel-files" title={entry.files.join('\n')}>{entry.files.slice(0, 3).join('、')}{entry.files.length > 3 ? '…' : ''}</div>}
              {entry.summary && <p className="parallel-summary">{entry.summary}</p>}
              <div className="parallel-actions">
                <button type="button" className="btn" data-testid="parallel-view" onClick={() => onSelect(thread.id)}>{t('parallel.view')}</button>
                <button type="button" className="btn btn-primary" data-testid="parallel-merge" disabled={!done}
                  onClick={() => onMerge(thread.id)}>
                  <GitMerge size={13} />{t('parallel.merge')}
                </button>
              </div>
            </article>
          )
        })}
      </div>
    </section>
  )
}
