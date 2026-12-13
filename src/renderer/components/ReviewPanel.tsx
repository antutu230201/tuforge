// Review 面板：看改动、逐行批注、按块或按文件接受 / 放弃、提交推送；工作树任务还能合并回主分支。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Check, ChevronDown, ChevronRight, CircleAlert, GitCommitHorizontal, GitMerge, GitBranch, MessageSquare, Pencil, Plus, RotateCcw, Send, Trash2, Undo2, X
} from 'lucide-react'
import type {
  DiffHunk, RecentCommit, ReviewDiff, ReviewFile, ReviewFileAction, ReviewHunkAction, ReviewScope
} from '../../shared/types'
import type { ThreadData } from '../logic/threads'
import { api, errorMessage } from '../api'
import { basename } from '../logic/format'
import { PanelShell } from './PanelShell'
import { useConfirm } from './ui'
import { useI18n, type StringKey } from '../i18n'

type ToastLevel = 'info' | 'success' | 'error'

const isActive = (thread: ThreadData): boolean => thread.state?.status === 'running' || thread.state?.status === 'awaiting'

/** 一条批注：对着某个文件的新行号留的话 */
interface ReviewNote {
  id: string
  path: string
  line: number
  text: string
  createdAt: number
}

const NOTES_KEY = 'tuforge-review-notes'

function loadNotes(sessionId: string): ReviewNote[] {
  try {
    const all = JSON.parse(localStorage.getItem(NOTES_KEY) ?? '{}') as Record<string, ReviewNote[]>
    const list = all[sessionId]
    return Array.isArray(list) ? list.filter((note) => note && typeof note.path === 'string' && typeof note.line === 'number' && typeof note.text === 'string') : []
  } catch {
    return []
  }
}

function storeNotes(sessionId: string, notes: ReviewNote[]): void {
  try {
    const all = JSON.parse(localStorage.getItem(NOTES_KEY) ?? '{}') as Record<string, ReviewNote[]>
    if (notes.length) all[sessionId] = notes
    else delete all[sessionId]
    localStorage.setItem(NOTES_KEY, JSON.stringify(all))
  } catch { /* 存不下就只留在界面上 */ }
}

const SCOPES: Array<{ id: ReviewScope; labelKey: StringKey; emptyKey: StringKey }> = [
  { id: 'unstaged', labelKey: 'review.scopeUnstaged', emptyKey: 'review.scopeUnstagedEmpty' },
  { id: 'staged', labelKey: 'review.scopeStaged', emptyKey: 'review.scopeStagedEmpty' },
  { id: 'branch', labelKey: 'review.scopeBranch', emptyKey: 'review.scopeBranchEmpty' }
]

const STATUS_LABEL_KEYS: Record<ReviewFile['status'], StringKey> = {
  A: 'review.statusAdded', D: 'review.statusDeleted', M: 'review.statusModified'
}

/** 把所有改动块的增删行数加起来 */
const counts = (file: ReviewFile): { add: number; del: number } =>
  file.hunks.reduce((sum, hunk) => ({
    add: sum.add + hunk.lines.filter((line) => line.type === 'add').length,
    del: sum.del + hunk.lines.filter((line) => line.type === 'del').length
  }), { add: 0, del: 0 })

export function ReviewPanel({ thread, onClose, onSendToAgent, onToast }: {
  thread: ThreadData
  onClose: () => void
  /** 把一段话发到这个任务里（"把批注发给 Agent"） */
  onSendToAgent: (text: string) => void
  onToast: (message: string, level?: ToastLevel) => void
}): React.JSX.Element {
  const { t } = useI18n()
  const [scope, setScope] = useState<ReviewScope>('unstaged')
  const [diff, setDiff] = useState<ReviewDiff | null>(null)
  /** 正在进行的操作（显示"处理中"并禁用按钮） */
  const [busy, setBusy] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  /** 改动很大的文件：用户点开过的 */
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [notes, setNotes] = useState<ReviewNote[]>(() => loadNotes(thread.id))
  const [commenting, setCommenting] = useState<{ path: string; line: number; id?: string; initial: string } | null>(null)
  const [message, setMessage] = useState('')
  const [commits, setCommits] = useState<RecentCommit[]>([])
  const [worktree, setWorktree] = useState<{ dirty: number; unmerged: number } | null>(null)
  const [confirm, confirmDialog] = useConfirm()
  const requestId = useRef(0)

  const setAndStore = (next: ReviewNote[]): void => {
    setNotes(next)
    storeNotes(thread.id, next)
  }

  /** 工作树里还有几个文件没提交、几个提交没合并。每次重新拉改动时一起刷新：提交、放弃之后按钮的状态要跟着变 */
  const inspect = useCallback(async (): Promise<void> => {
    if (thread.isolation !== 'worktree') { setWorktree(null); return }
    try { setWorktree(await api().worktreeInspect(thread.id)) } catch { setWorktree(null) }
  }, [thread.id, thread.isolation])

  const load = useCallback(async (): Promise<void> => {
    const id = ++requestId.current
    let next: ReviewDiff
    try {
      next = await api().reviewDiff(thread.id, scope)
    } catch (err) {
      next = { scope, branch: '', upstream: null, ahead: null, behind: null, base: null, files: [], error: errorMessage(err) }
    }
    // 用户已经切到别的视图了：晚到的结果丢掉
    if (id === requestId.current) setDiff(next)
    try { setCommits(await api().reviewCommits(thread.id)) } catch { setCommits([]) }
    void inspect()
  }, [thread.id, scope, inspect])

  useEffect(() => {
    void load()
    // 换了线程或者切换本地 / 工作树：之前的批注不属于这里了
    setNotes(loadNotes(thread.id))
    setCommenting(null)
  }, [load, thread.id])

  // 任务跑完一轮后文件可能变了：重新看一遍
  const endedAt = thread.state?.endedAt
  useEffect(() => { if (endedAt) void load() }, [endedAt]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void inspect() }, [inspect, endedAt])

  /** 包一层：执行、转圈、出错提示、重新拉 diff */
  const act = async (label: string, run: () => Promise<unknown>, after?: () => void): Promise<void> => {
    setBusy(label)
    try {
      await run()
      after?.()
      await load()
    } catch (err) {
      onToast(errorMessage(err), 'error')
    } finally {
      setBusy(null)
    }
  }

  const confirmLose = async (title: string, body: string, ok: string): Promise<boolean> =>
    confirm({ title, body, okLabel: ok, danger: true })
  const LOSE_HINT = t('review.loseHint')

  const hunkAction = async (file: ReviewFile, hunk: DiffHunk, action: ReviewHunkAction): Promise<void> => {
    const losing = action === 'revert' || action === 'revert-staged'
    if (losing && !(await confirmLose(t('review.discardHunkTitle'), t('review.discardHunkBody', { path: file.path, hint: LOSE_HINT }), t('review.discard')))) return
    await act(t('review.processingHunk'), () => api().reviewHunk(thread.id, action, file.path, hunk.id), () => {
      if (losing) {
        // 这一块从文件里没了：上面的批注留着也没有意义
        const first = hunk.newStart
        const last = hunk.newStart + hunk.lines.filter((line) => line.type !== 'del').length
        setAndStore(notes.filter((note) => !(note.path === file.path && note.line >= first && note.line <= last)))
        if (commenting && commenting.path === file.path && commenting.line >= first && commenting.line <= last) setCommenting(null)
      }
    })
  }

  const fileAction = async (file: ReviewFile, action: ReviewFileAction): Promise<void> => {
    if (action === 'revert' && !(await confirmLose(t('review.discardFileTitle', { name: basename(file.path) }), t('review.discardFileBody', { hint: LOSE_HINT }), t('review.discard')))) return
    await act(t(action === 'stage' ? 'review.processingFileStage' : action === 'unstage' ? 'review.processingFileUnstage' : 'review.processingFileDiscard'), () => api().reviewFile(thread.id, action, file.path), () => {
      if (action === 'revert') {
        setAndStore(notes.filter((note) => note.path !== file.path))
        if (commenting?.path === file.path) setCommenting(null)
      }
    })
  }

  const allAction = async (action: 'stage' | 'unstage' | 'revert'): Promise<void> => {
    if (action === 'revert' && !(await confirmLose(t('review.discardAllTitle'), t('review.discardAllBody', { hint: LOSE_HINT }), t('review.discardAll')))) return
    await act(t(action === 'stage' ? 'review.processingStageAll' : action === 'unstage' ? 'review.processingUnstageAll' : 'review.processingDiscardAll'), () => api().reviewAll(thread.id, action), () => {
      if (action === 'revert') {
        setAndStore([])
        setCommenting(null)
      }
    })
  }

  const commit = async (): Promise<void> => {
    if (!message.trim()) { onToast(t('review.commitMessageRequired'), 'error'); return }
    await act(t('review.committing'), async () => {
      const result = await api().reviewCommit(thread.id, message)
      onToast(t('review.committed', { hash: result.hash, subject: result.subject }), 'success')
      setMessage('')
    })
  }

  const push = async (): Promise<void> => {
    if (!(await confirm({
      title: t('review.pushTitle'),
      body: t('review.pushBody', { branch: diff?.branch || t('review.currentBranch') }),
      okLabel: t('review.push')
    }))) return
    await act(t('review.pushing'), async () => {
      const result = await api().reviewPush(thread.id)
      onToast(t('review.pushed', { branch: result.branch }), 'success')
    })
  }

  const merge = async (): Promise<void> => {
    if (worktree && worktree.dirty > 0) { onToast(t('review.mergeDirty'), 'error'); return }
    if (!(await confirm({
      title: t('review.mergeTitle'),
      body: t('review.mergeBody', { branch: thread.worktree?.branch ?? t('review.thisBranch'), base: thread.worktree?.base ?? t('common.mainBranch') }),
      okLabel: t('review.merge')
    }))) return
    await act(t('review.merging'), async () => {
      const result = await api().reviewMerge(thread.id)
      onToast(t('review.mergedTo', { target: result.target }), 'success')
    })
  }

  const cleanWorktree = async (): Promise<void> => {
    const deleteBranch = (worktree?.unmerged ?? 0) === 0
    const ok = await confirmLose(t('review.cleanTitle'), [
      worktree?.dirty ? t('review.cleanDirty', { count: worktree.dirty }) : t('review.cleanNoDirty'),
      deleteBranch
        ? t('review.cleanMerged')
        : t('review.cleanUnmerged', { count: worktree?.unmerged ?? 0 }),
      t('review.cleanBackToLocal')
    ].join(' '), t('review.clean'))
    if (!ok) return
    await act(t('review.cleaning'), () => api().worktreeRemove(thread.id, deleteBranch), () => onToast(t('review.cleaned'), 'success'))
  }

  const saveNote = (text: string): void => {
    const value = text.trim()
    const current = commenting
    setCommenting(null)
    if (!current) return
    if (!value) {
      // 清空输入框 = 删掉这条批注
      if (current.id) setAndStore(notes.filter((note) => note.id !== current.id))
      return
    }
    if (current.id) setAndStore(notes.map((note) => (note.id === current.id ? { ...note, text: value } : note)))
    else {
      // 一行只留一条：这一行已经有批注的话就更新它
      const rest = notes.filter((note) => !(note.path === current.path && note.line === current.line))
      setAndStore([...rest, {
        id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        path: current.path, line: current.line, text: value, createdAt: Date.now()
      }])
    }
  }

  const sendNotes = (): void => {
    if (!notes.length) return
    // 按文件和行号排好，Agent 读起来顺
    const ordered = [...notes].sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line)
    const body = ordered.map((note, i) => `${i + 1}. ${note.path}:${note.line} —— ${note.text}`).join('\n')
    onSendToAgent(t('review.sendNotesPrompt', { count: ordered.length, body }))
    setAndStore([])
    setCommenting(null)
    onToast(t('review.notesSent', { count: ordered.length }), 'success')
  }

  const notesByLine = useMemo(() => {
    const map = new Map<string, ReviewNote[]>()
    for (const note of notes) {
      const key = `${note.path}:${note.line}`
      map.set(key, [...(map.get(key) ?? []), note])
    }
    return map
  }, [notes])

  const files = diff?.files ?? []
  const total = files.map(counts).reduce((sum, item) => ({ add: sum.add + item.add, del: sum.del + item.del }), { add: 0, del: 0 })
  const isWorktree = thread.isolation === 'worktree'

  return (
    <PanelShell title="Review" onClose={onClose} className="review-shell" right={
      <button type="button" className="icon-btn icon-btn-xs" title={t('common.refresh')} aria-label={t('common.refresh')} data-testid="review-refresh" disabled={Boolean(busy)} onClick={() => { void load() }}>
        <RotateCcw size={14} />
      </button>
    }>
      {confirmDialog}
      <div className="review-tabs segmented" role="tablist" aria-label={t('review.scopeLabel')}>
        {SCOPES.map((item) => (
          <button key={item.id} type="button" role="tab" aria-selected={scope === item.id} data-testid={`review-scope-${item.id}`}
            className={`segment ${scope === item.id ? 'segment-on' : ''}`}
            onClick={() => {
              // 点的已经是当前页签就什么都别做：清掉了改动却不会触发重新加载，面板会变成一片空白
              if (scope === item.id) return
              setDiff(null)
              setScope(item.id)
            }}>
            {t(item.labelKey)}
          </button>
        ))}
      </div>

      {busy && <div className="review-busy" role="status">{busy}</div>}

      {diff?.error && <div className="panel-error" data-testid="review-error"><CircleAlert size={14} />{diff.error}</div>}

      {diff && !diff.error && (
        <>
          <div className="review-summary">
            <span className="review-branch" title={diff.upstream ? t('review.upstream', { name: diff.upstream }) : undefined}>
              <GitBranch size={13} />{diff.branch || t('review.noCommitsYet')}
              {diff.ahead !== null && diff.behind !== null && <span className="review-tracking"> ↑{diff.ahead} ↓{diff.behind}</span>}
            </span>
            {files.length > 0 && (
              <span className="review-counts" data-testid="review-counts">
                {t('review.fileCount', { count: files.length })} <b className="diff-add-text">+{total.add}</b> <b className="diff-del-text">−{total.del}</b>
              </span>
            )}
          </div>
          {scope === 'branch' && diff.base && <div className="review-muted">{t('review.base', { base: diff.base })}</div>}

          {scope !== 'branch' && files.length > 0 && (
            <div className="review-bulk">
              {scope === 'unstaged' ? (
                <>
                  <button type="button" className="btn btn-ghost" data-testid="review-stage-all" disabled={Boolean(busy)} onClick={() => { void allAction('stage') }}>
                    <Check size={13} />{t('review.stageAll')}
                  </button>
                  <button type="button" className="btn btn-ghost btn-danger-text" data-testid="review-revert-all" disabled={Boolean(busy)} onClick={() => { void allAction('revert') }}>
                    <Undo2 size={13} />{t('review.discardAll')}
                  </button>
                </>
              ) : (
                <button type="button" className="btn btn-ghost" data-testid="review-unstage-all" disabled={Boolean(busy)} onClick={() => { void allAction('unstage') }}>
                  <RotateCcw size={13} />{t('review.unstageAll')}
                </button>
              )}
            </div>
          )}

          {files.length === 0 && <div className="panel-empty" data-testid="review-empty">{t(SCOPES.find((item) => item.id === scope)?.emptyKey ?? 'review.scopeUnstagedEmpty')}</div>}

          {files.map((file) => {
            // 改动很大的文件默认折叠，点开看过一次就一直开着
            const open = !collapsed.has(file.path) && (!file.tooLarge || expanded.has(file.path))
            const toggleFile = (): void => {
              if (file.tooLarge) setExpanded((prev) => { const next = new Set(prev); if (next.has(file.path)) next.delete(file.path); else next.add(file.path); return next })
              else setCollapsed((prev) => {
                const next = new Set(prev)
                if (next.has(file.path)) next.delete(file.path)
                else next.add(file.path)
                return next
              })
            }
            const fileCounts = counts(file)
            const fileNotes = notes.filter((note) => note.path === file.path).length
            return (
              <section key={file.path} className="review-file" data-testid="review-file" data-path={file.path}>
                <header className="review-file-head">
                  <button type="button" className="review-file-toggle" aria-expanded={open} onClick={toggleFile}>
                    {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                    <span className={`review-status review-status-${file.status}`}>{t(STATUS_LABEL_KEYS[file.status])}</span>
                    <span className="review-path" title={file.path}>{file.path}</span>
                    {fileNotes > 0 && <span className="review-note-count" title={t('review.noteCountTitle', { count: fileNotes })}><MessageSquare size={12} />{fileNotes}</span>}
                    {file.hunks.length > 0 && <span className="review-file-counts"><b className="diff-add-text">+{fileCounts.add}</b> <b className="diff-del-text">−{fileCounts.del}</b></span>}
                  </button>
                  {scope !== 'branch' && !file.tooLarge && (
                    <span className="review-file-actions">
                      {scope === 'unstaged' ? (
                        <>
                          <button type="button" className="btn btn-ghost" title={t('review.stageFileTitle')} data-testid="review-stage-file" disabled={Boolean(busy)}
                            onClick={() => { void fileAction(file, 'stage') }}><Check size={13} />{t('review.stage')}</button>
                          <button type="button" className="btn btn-ghost btn-danger-text" title={t('review.discardFileTitle2')} data-testid="review-revert-file" disabled={Boolean(busy)}
                            onClick={() => { void fileAction(file, 'revert') }}><Undo2 size={13} />{t('review.discard')}</button>
                        </>
                      ) : (
                        <>
                          <button type="button" className="btn btn-ghost" title={t('review.unstageFileTitle')} data-testid="review-unstage-file" disabled={Boolean(busy)}
                            onClick={() => { void fileAction(file, 'unstage') }}><RotateCcw size={13} />{t('review.unstage')}</button>
                          <button type="button" className="btn btn-ghost btn-danger-text" title={t('review.restoreFileTitle')} data-testid="review-revert-file" disabled={Boolean(busy)}
                            onClick={() => { void fileAction(file, 'revert') }}><Undo2 size={13} />{t('review.discard')}</button>
                        </>
                      )}
                    </span>
                  )}
                </header>
                {open && (
                  file.binary ? (
                    <div className="review-nodiff">{t('review.binary')}</div>
                  ) : (
                    <div className="review-hunks">
                      {file.hunks.map((hunk) => (
                        <div key={hunk.id} className="review-hunk" data-testid="review-hunk">
                          <div className="review-hunk-head">
                            <span className="review-hunk-header">{hunk.header}</span>
                            {scope !== 'branch' && (
                              <span className="review-hunk-actions">
                                {scope === 'unstaged' ? (
                                  <>
                                    <button type="button" className="btn btn-ghost btn-accept" title={t('review.acceptHunkTitle')} data-testid="review-stage-hunk" disabled={Boolean(busy)}
                                      onClick={() => { void hunkAction(file, hunk, 'stage') }}><Check size={13} />{t('review.accept')}</button>
                                    <button type="button" className="btn btn-ghost btn-danger-text" title={t('review.discardHunkTitle2')} data-testid="review-revert-hunk" disabled={Boolean(busy)}
                                      onClick={() => { void hunkAction(file, hunk, 'revert') }}><X size={13} />{t('review.discard')}</button>
                                  </>
                                ) : (
                                  <>
                                    <button type="button" className="btn btn-ghost" title={t('review.unstageHunkTitle')} data-testid="review-unstage-hunk" disabled={Boolean(busy)}
                                      onClick={() => { void hunkAction(file, hunk, 'unstage') }}><RotateCcw size={13} />{t('review.unstage')}</button>
                                    <button type="button" className="btn btn-ghost btn-danger-text" title={t('review.revertHunkTitle')} data-testid="review-revert-hunk" disabled={Boolean(busy)}
                                      onClick={() => { void hunkAction(file, hunk, 'revert-staged') }}><X size={13} />{t('review.revert')}</button>
                                  </>
                                )}
                              </span>
                            )}
                          </div>
                          <div className="diff-table">
                            {hunk.lines.map((line, index) => {
                              const key = `${file.path}:${line.newNo}:${index}`
                              const lineNotes = line.type === 'add' && line.newNo !== null ? notesByLine.get(`${file.path}:${line.newNo}`) ?? [] : []
                              const isCommenting = commenting?.path === file.path && commenting?.line === line.newNo && line.newNo !== null
                              return (
                                <div key={key} className={`diff-line-wrap diff-line-wrap-${line.type}`}>
                                  <div
                                    className={`diff-line diff-${line.type} ${lineNotes.length ? 'diff-line-noted' : ''}`}
                                    data-testid="diff-line"
                                    data-line={line.newNo ?? undefined}
                                    data-type={line.type}
                                  >
                                    <span className="diff-no">{line.oldNo ?? ''}</span>
                                    <span className="diff-no">{line.newNo ?? ''}</span>
                                    <span className="diff-sign">{line.type === 'add' ? '+' : line.type === 'del' ? '−' : ' '}</span>
                                    <span className="diff-text">{line.text || ' '}</span>
                                    {line.type === 'add' && line.newNo !== null && (
                                      <button
                                        type="button"
                                        className={`diff-comment-btn ${lineNotes.length ? 'diff-comment-btn-noted' : ''}`}
                                        title={lineNotes.length ? t('review.lineNotesTitle', { count: lineNotes.length }) : t('review.addNoteTitle')}
                                        aria-label={lineNotes.length ? t('review.editNote') : t('review.addNote')}
                                        data-testid="diff-comment"
                                        onClick={() => setCommenting(isCommenting
                                          ? null
                                          : { path: file.path, line: line.newNo!, id: lineNotes[0]?.id, initial: lineNotes[0]?.text ?? '' })}
                                      >
                                        {lineNotes.length ? <MessageSquare size={12} /> : <Plus size={12} />}
                                      </button>
                                    )}
                                  </div>
                                  {isCommenting && (
                                    <NoteEditor initial={commenting?.initial ?? ''} onCancel={() => setCommenting(null)} onSave={saveNote} />
                                  )}
                                </div>
                              )
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  )
                )}
                {!open && (
                  <button type="button" className="review-expand" onClick={toggleFile}>
                    {file.tooLarge ? t('review.tooLarge') : t('review.collapsed')}
                  </button>
                )}
              </section>
            )
          })}

          {notes.length > 0 && (
            <div className="review-send" data-testid="review-send">
              <span><MessageSquare size={13} />{t('review.notesCount', { count: notes.length })}</span>
              <button type="button" className="btn btn-ghost" title={t('review.clearNotesTitle')} disabled={Boolean(busy)} onClick={() => { setAndStore([]); setCommenting(null) }}>
                <Trash2 size={13} />{t('review.clear')}
              </button>
              <button type="button" className="btn btn-primary" data-testid="review-send-notes" disabled={Boolean(busy)} onClick={sendNotes}>
                <Send size={13} />{t('review.sendToAgent')}
              </button>
            </div>
          )}
        </>
      )}

      <div className="review-commit">
        <textarea value={message} data-testid="review-commit-message" rows={3} placeholder={t('review.commitPlaceholder')} aria-label={t('review.commitMessageLabel')} 
          onChange={(event) => setMessage(event.target.value)} />
        <div className="review-commit-actions">
          <button type="button" className="btn btn-primary" data-testid="review-commit" disabled={Boolean(busy) || !message.trim()} onClick={() => { void commit() }}>
            <GitCommitHorizontal size={14} />{t('review.commit')}
          </button>
          <button type="button" className="btn" data-testid="review-push" disabled={Boolean(busy)} title={t('review.pushTitle2')} onClick={() => { void push() }}>
            {diff?.ahead ? t('review.pushAhead', { count: diff.ahead }) : t('review.push')}
          </button>
        </div>
        {commits.length > 0 && (
          <div className="review-commits" data-testid="review-commits">
            {commits.map((item, index) => (
              <div key={item.hash} className={`review-commit-row ${index === 0 ? 'review-commit-row-latest' : ''}`}>
                <code>{item.hash}</code><span title={item.subject}>{item.subject}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {isWorktree && (
        <div className="review-worktree" data-testid="review-worktree">
          <div className="section-title"><span>{t('common.worktree')}</span></div>
          <p className="review-muted">
            {t('review.worktreeBranch', { branch: thread.worktree?.branch ?? '…', base: thread.worktree?.base ?? '…' })}
            {worktree && worktree.dirty > 0 && t('review.worktreeDirty', { count: worktree.dirty })}
            {worktree && worktree.unmerged > 0 && t('review.worktreeUnmerged', { count: worktree.unmerged })}
            {worktree && worktree.dirty === 0 && worktree.unmerged === 0 && t('review.worktreeMerged')}
          </p>
          <div className="review-worktree-actions">
            <button type="button" className="btn" data-testid="review-merge" disabled={Boolean(busy) || (worktree?.dirty ?? 0) > 0} onClick={() => { void merge() }}>
              <GitMerge size={14} />{t('review.mergeBackTo', { base: thread.worktree?.base ?? t('common.mainBranch') })}
            </button>
            <button type="button" className="btn btn-danger-text" data-testid="review-clean-worktree" disabled={Boolean(busy) || isActive(thread)} onClick={() => { void cleanWorktree() }}>
              <Trash2 size={13} />{t('review.cleanWorktree')}
            </button>
          </div>
        </div>
      )}
    </PanelShell>
  )
}

function NoteEditor({ initial, onSave, onCancel }: { initial: string; onSave: (text: string) => void; onCancel: () => void }): React.JSX.Element {
  const { t } = useI18n()
  const [value, setValue] = useState(initial)
  return (
    <div className="note-editor" data-testid="note-editor">
      <textarea
        autoFocus
        rows={3}
        value={value}
        data-testid="note-input"
        placeholder={t('review.notePlaceholder')}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          // Ctrl+Enter 保存；Esc 取消。回车照常换行
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); onSave(value) }
          if (event.key === 'Escape') { event.stopPropagation(); onCancel() }
        }}
      />
      <div className="note-editor-actions">
        <span className="review-muted">{t('review.noteSaveHint')}</span>
        <button type="button" className="btn btn-ghost" onClick={onCancel}>{t('common.cancel')}</button>
        <button type="button" className="btn btn-primary" data-testid="note-save" onClick={() => onSave(value)}>
          {initial ? t('common.save') : t('review.leaveNote')}<Pencil size={12} />
        </button>
      </div>
    </div>
  )
}
