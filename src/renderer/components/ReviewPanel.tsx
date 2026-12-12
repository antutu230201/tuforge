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

const SCOPES: Array<{ id: ReviewScope; label: string; empty: string }> = [
  { id: 'unstaged', label: '未暂存', empty: '没有未暂存的改动。Agent 改了文件之后，会出现在这里。' },
  { id: 'staged', label: '已暂存', empty: '没有已暂存的改动。在「未暂存」里对要留下的块点 ✓，它们会到这里等提交。' },
  { id: 'branch', label: '分支', empty: '这条分支相对起点没有新的提交。' }
]

const STATUS_LABEL: Record<ReviewFile['status'], string> = { A: '新增', D: '删除', M: '修改' }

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
  const LOSE_HINT = '放弃前会自动留一份备份，需要的话可以从右上角的菜单里回滚到检查点。'

  const hunkAction = async (file: ReviewFile, hunk: DiffHunk, action: ReviewHunkAction): Promise<void> => {
    const losing = action === 'revert' || action === 'revert-staged'
    if (losing && !(await confirmLose('放弃这块改动？', `「${file.path}」里这一块的改动会被撤掉。${LOSE_HINT}`, '放弃'))) return
    await act('正在处理这块改动…', () => api().reviewHunk(thread.id, action, file.path, hunk.id), () => {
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
    const label = action === 'stage' ? '暂存' : action === 'unstage' ? '取消暂存' : '放弃'
    if (action === 'revert' && !(await confirmLose(`放弃「${basename(file.path)}」的全部改动？`, `这个文件会恢复成改动前的样子。${LOSE_HINT}`, '放弃'))) return
    await act(`正在${label}文件…`, () => api().reviewFile(thread.id, action, file.path), () => {
      if (action === 'revert') {
        setAndStore(notes.filter((note) => note.path !== file.path))
        if (commenting?.path === file.path) setCommenting(null)
      }
    })
  }

  const allAction = async (action: 'stage' | 'unstage' | 'revert'): Promise<void> => {
    const label = action === 'stage' ? '全部暂存' : action === 'unstage' ? '全部取消暂存' : '全部放弃'
    if (action === 'revert' && !(await confirmLose('放弃所有未提交的改动？', `包括已经暂存和还没暂存的，一共会撤掉。${LOSE_HINT}`, '全部放弃'))) return
    await act(`正在${label}…`, () => api().reviewAll(thread.id, action), () => {
      if (action === 'revert') {
        setAndStore([])
        setCommenting(null)
      }
    })
  }

  const commit = async (): Promise<void> => {
    if (!message.trim()) { onToast('先写一条提交信息', 'error'); return }
    await act('正在提交…', async () => {
      const result = await api().reviewCommit(thread.id, message)
      onToast(`已提交 ${result.hash} ${result.subject}`, 'success')
      setMessage('')
    })
  }

  const push = async (): Promise<void> => {
    if (!(await confirm({
      title: '推送到远程仓库？',
      body: `把「${diff?.branch || '当前分支'}」推到 origin。推上去的提交别人就能看到了。`,
      okLabel: '推送'
    }))) return
    await act('正在推送…', async () => {
      const result = await api().reviewPush(thread.id)
      onToast(`已推送 ${result.branch}`, 'success')
    })
  }

  const merge = async (): Promise<void> => {
    if (worktree && worktree.dirty > 0) { onToast('工作树里还有没提交的改动，先提交或放弃再合并', 'error'); return }
    if (!(await confirm({
      title: '合并回主分支？',
      body: `把「${thread.worktree?.branch ?? '这个分支'}」上的提交合并进「${thread.worktree?.base ?? '主分支'}」。有冲突的话会自动撤回合并，不动任何文件。`,
      okLabel: '合并'
    }))) return
    await act('正在合并…', async () => {
      const result = await api().reviewMerge(thread.id)
      onToast(`已合并到 ${result.target}`, 'success')
    })
  }

  const cleanWorktree = async (): Promise<void> => {
    const deleteBranch = (worktree?.unmerged ?? 0) === 0
    const ok = await confirmLose('清理这个工作树？', [
      worktree?.dirty ? `工作树里还有 ${worktree.dirty} 个没提交的文件，清理后这些改动就没了。` : '工作树里没有未提交的改动。',
      deleteBranch
        ? '分支上的提交都已经合并，工作树目录和分支会一起删掉。'
        : `分支上还有 ${worktree?.unmerged} 个提交没合并：工作树目录会删掉，分支会保留。`,
      '这个任务之后回到本地模式，继续直接改项目目录。'
    ].join(' '), '清理')
    if (!ok) return
    await act('正在清理工作树…', () => api().worktreeRemove(thread.id, deleteBranch), () => onToast('工作树已清理', 'success'))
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
    onSendToAgent(`我在 Review 面板里对改动留了 ${ordered.length} 条批注，请逐条处理并说明改了什么：\n${body}`)
    setAndStore([])
    setCommenting(null)
    onToast(`已把 ${ordered.length} 条批注发给 Agent`, 'success')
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
      <button type="button" className="icon-btn icon-btn-xs" title="刷新" aria-label="刷新" data-testid="review-refresh" disabled={Boolean(busy)} onClick={() => { void load() }}>
        <RotateCcw size={14} />
      </button>
    }>
      {confirmDialog}
      <div className="review-tabs segmented" role="tablist" aria-label="改动范围">
        {SCOPES.map((item) => (
          <button key={item.id} type="button" role="tab" aria-selected={scope === item.id} data-testid={`review-scope-${item.id}`}
            className={`segment ${scope === item.id ? 'segment-on' : ''}`}
            onClick={() => {
              // 点的已经是当前页签就什么都别做：清掉了改动却不会触发重新加载，面板会变成一片空白
              if (scope === item.id) return
              setDiff(null)
              setScope(item.id)
            }}>
            {item.label}
          </button>
        ))}
      </div>

      {busy && <div className="review-busy" role="status">{busy}</div>}

      {diff?.error && <div className="panel-error" data-testid="review-error"><CircleAlert size={14} />{diff.error}</div>}

      {diff && !diff.error && (
        <>
          <div className="review-summary">
            <span className="review-branch" title={diff.upstream ? `上游 ${diff.upstream}` : undefined}>
              <GitBranch size={13} />{diff.branch || '（还没有提交）'}
              {diff.ahead !== null && diff.behind !== null && <span className="review-tracking"> ↑{diff.ahead} ↓{diff.behind}</span>}
            </span>
            {files.length > 0 && (
              <span className="review-counts" data-testid="review-counts">
                {files.length} 个文件 <b className="diff-add-text">+{total.add}</b> <b className="diff-del-text">−{total.del}</b>
              </span>
            )}
          </div>
          {scope === 'branch' && diff.base && <div className="review-muted">对比起点：{diff.base}</div>}

          {scope !== 'branch' && files.length > 0 && (
            <div className="review-bulk">
              {scope === 'unstaged' ? (
                <>
                  <button type="button" className="btn btn-ghost" data-testid="review-stage-all" disabled={Boolean(busy)} onClick={() => { void allAction('stage') }}>
                    <Check size={13} />全部暂存
                  </button>
                  <button type="button" className="btn btn-ghost btn-danger-text" data-testid="review-revert-all" disabled={Boolean(busy)} onClick={() => { void allAction('revert') }}>
                    <Undo2 size={13} />全部放弃
                  </button>
                </>
              ) : (
                <button type="button" className="btn btn-ghost" data-testid="review-unstage-all" disabled={Boolean(busy)} onClick={() => { void allAction('unstage') }}>
                  <RotateCcw size={13} />全部取消暂存
                </button>
              )}
            </div>
          )}

          {files.length === 0 && <div className="panel-empty" data-testid="review-empty">{SCOPES.find((item) => item.id === scope)?.empty}</div>}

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
                    <span className={`review-status review-status-${file.status}`}>{STATUS_LABEL[file.status]}</span>
                    <span className="review-path" title={file.path}>{file.path}</span>
                    {fileNotes > 0 && <span className="review-note-count" title={`${fileNotes} 条批注`}><MessageSquare size={12} />{fileNotes}</span>}
                    {file.hunks.length > 0 && <span className="review-file-counts"><b className="diff-add-text">+{fileCounts.add}</b> <b className="diff-del-text">−{fileCounts.del}</b></span>}
                  </button>
                  {scope !== 'branch' && !file.tooLarge && (
                    <span className="review-file-actions">
                      {scope === 'unstaged' ? (
                        <>
                          <button type="button" className="btn btn-ghost" title="这个文件的全部改动都暂存" data-testid="review-stage-file" disabled={Boolean(busy)}
                            onClick={() => { void fileAction(file, 'stage') }}><Check size={13} />暂存</button>
                          <button type="button" className="btn btn-ghost btn-danger-text" title="放弃这个文件的全部改动" data-testid="review-revert-file" disabled={Boolean(busy)}
                            onClick={() => { void fileAction(file, 'revert') }}><Undo2 size={13} />放弃</button>
                        </>
                      ) : (
                        <>
                          <button type="button" className="btn btn-ghost" title="取消暂存这个文件（改动留在工作区）" data-testid="review-unstage-file" disabled={Boolean(busy)}
                            onClick={() => { void fileAction(file, 'unstage') }}><RotateCcw size={13} />取消暂存</button>
                          <button type="button" className="btn btn-ghost btn-danger-text" title="把这个文件恢复成上次提交的样子" data-testid="review-revert-file" disabled={Boolean(busy)}
                            onClick={() => { void fileAction(file, 'revert') }}><Undo2 size={13} />放弃</button>
                        </>
                      )}
                    </span>
                  )}
                </header>
                {open && (
                  file.binary ? (
                    <div className="review-nodiff">二进制文件，不显示内容。</div>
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
                                    <button type="button" className="btn btn-ghost btn-accept" title="接受这块：加入暂存区" data-testid="review-stage-hunk" disabled={Boolean(busy)}
                                      onClick={() => { void hunkAction(file, hunk, 'stage') }}><Check size={13} />接受</button>
                                    <button type="button" className="btn btn-ghost btn-danger-text" title="放弃这块：从文件里撤掉" data-testid="review-revert-hunk" disabled={Boolean(busy)}
                                      onClick={() => { void hunkAction(file, hunk, 'revert') }}><X size={13} />放弃</button>
                                  </>
                                ) : (
                                  <>
                                    <button type="button" className="btn btn-ghost" title="取消暂存：改动留在工作区" data-testid="review-unstage-hunk" disabled={Boolean(busy)}
                                      onClick={() => { void hunkAction(file, hunk, 'unstage') }}><RotateCcw size={13} />取消暂存</button>
                                    <button type="button" className="btn btn-ghost btn-danger-text" title="撤回：暂存区和工作区里都撤掉" data-testid="review-revert-hunk" disabled={Boolean(busy)}
                                      onClick={() => { void hunkAction(file, hunk, 'revert-staged') }}><X size={13} />撤回</button>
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
                                        title={lineNotes.length ? `${lineNotes.length} 条批注，点击查看或修改` : '给这一行留条批注'}
                                        aria-label={lineNotes.length ? '修改批注' : '添加批注'}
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
                    {file.tooLarge ? '改动很大，点开查看' : '已折叠，点开查看'}
                  </button>
                )}
              </section>
            )
          })}

          {notes.length > 0 && (
            <div className="review-send" data-testid="review-send">
              <span><MessageSquare size={13} />{notes.length} 条批注</span>
              <button type="button" className="btn btn-ghost" title="清空全部批注" disabled={Boolean(busy)} onClick={() => { setAndStore([]); setCommenting(null) }}>
                <Trash2 size={13} />清空
              </button>
              <button type="button" className="btn btn-primary" data-testid="review-send-notes" disabled={Boolean(busy)} onClick={sendNotes}>
                <Send size={13} />发给 Agent
              </button>
            </div>
          )}
        </>
      )}

      <div className="review-commit">
        <textarea value={message} data-testid="review-commit-message" rows={3} placeholder="提交信息，比如：feat: 修复登录跳转" aria-label="提交信息"
          onChange={(event) => setMessage(event.target.value)} />
        <div className="review-commit-actions">
          <button type="button" className="btn btn-primary" data-testid="review-commit" disabled={Boolean(busy) || !message.trim()} onClick={() => { void commit() }}>
            <GitCommitHorizontal size={14} />提交
          </button>
          <button type="button" className="btn" data-testid="review-push" disabled={Boolean(busy)} title="推送当前分支到 origin" onClick={() => { void push() }}>
            推送{diff?.ahead ? `（${diff.ahead} 个提交）` : ''}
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
          <div className="section-title"><span>工作树</span></div>
          <p className="review-muted">
            分支 <code>{thread.worktree?.branch ?? '…'}</code>，基于 <code>{thread.worktree?.base ?? '…'}</code>。
            {worktree && worktree.dirty > 0 && <> 有 <b className="diff-del-text">{worktree.dirty}</b> 个文件没提交。</>}
            {worktree && worktree.unmerged > 0 && <> 有 <b>{worktree.unmerged}</b> 个提交还没合并回主分支。</>}
            {worktree && worktree.dirty === 0 && worktree.unmerged === 0 && <> 改动都已经合并了。</>}
          </p>
          <div className="review-worktree-actions">
            <button type="button" className="btn" data-testid="review-merge" disabled={Boolean(busy) || (worktree?.dirty ?? 0) > 0} onClick={() => { void merge() }}>
              <GitMerge size={14} />合并回 {thread.worktree?.base ?? '主分支'}
            </button>
            <button type="button" className="btn btn-danger-text" data-testid="review-clean-worktree" disabled={Boolean(busy) || isActive(thread)} onClick={() => { void cleanWorktree() }}>
              <Trash2 size={13} />清理工作树
            </button>
          </div>
        </div>
      )}
    </PanelShell>
  )
}

function NoteEditor({ initial, onSave, onCancel }: { initial: string; onSave: (text: string) => void; onCancel: () => void }): React.JSX.Element {
  const [value, setValue] = useState(initial)
  return (
    <div className="note-editor" data-testid="note-editor">
      <textarea
        autoFocus
        rows={3}
        value={value}
        data-testid="note-input"
        placeholder="对这一行有什么想说的？比如：这里要判空"
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          // Ctrl+Enter 保存；Esc 取消。回车照常换行
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); onSave(value) }
          if (event.key === 'Escape') { event.stopPropagation(); onCancel() }
        }}
      />
      <div className="note-editor-actions">
        <span className="review-muted">Ctrl+Enter 保存</span>
        <button type="button" className="btn btn-ghost" onClick={onCancel}>取消</button>
        <button type="button" className="btn btn-primary" data-testid="note-save" onClick={() => onSave(value)}>
          {initial ? '保存' : '留下批注'}<Pencil size={12} />
        </button>
      </div>
    </div>
  )
}
