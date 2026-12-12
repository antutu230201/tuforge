// Review 面板的 IPC：取 diff、按块/按文件 暂存、取消暂存、还原、提交、推送、合并，以及工作树的清理
import type { RecentCommit, ReviewAllAction, ReviewDiff, ReviewFileAction, ReviewHunkAction, ReviewScope } from '../../shared/types'
import {
  commit, getReviewDiff, mergeBranch, push, revertAll, revertFile, revertHunk, revertStagedHunk,
  stageAll, stageFile, stageHunk, unstageAll, unstageFile, unstageHunk
} from '../../agent/review'
import { currentBranch, recentCommits, repoRoot, upstreamInfo } from '../../agent/git'
import { dirtyCount, removeWorktree, unmergedCount } from '../../agent/worktree'
import type { AppContext } from '../context'
import { handle, requireString, trustMainWindow } from './util'

const HUNK_ACTIONS: ReviewHunkAction[] = ['stage', 'unstage', 'revert', 'revert-staged']
const FILE_ACTIONS: ReviewFileAction[] = ['stage', 'unstage', 'revert']
const ALL_ACTIONS: ReviewAllAction[] = ['stage', 'unstage', 'revert']

export function registerReviewIpc(ctx: AppContext): void {
  const trusted = trustMainWindow(ctx.getWindow)

  /** 这个线程的 Git 仓库；不是仓库就报错并告诉用户怎么办 */
  const repoOf = async (sessionId: string): Promise<string> => {
    const info = ctx.runs.requireWorkspace(sessionId)
    const repo = await repoRoot(info.workspace)
    if (!repo) throw new Error('当前工作区不是 Git 仓库。在终端里执行 git init 并提交一次之后，Review 面板才能工作。')
    return repo
  }
  const backupDirOf = (sessionId: string): string => ctx.runs.checkpointDirOf(ctx.runs.requireWorkspace(sessionId).workspace)

  handle(trusted, 'review:diff', async (sessionId: string, scope: ReviewScope = 'unstaged'): Promise<ReviewDiff> => {
    const info = ctx.runs.requireWorkspace(sessionId)
    const empty: ReviewDiff = { scope, branch: '', upstream: null, ahead: null, behind: null, base: null, files: [] }
    const repo = await repoRoot(info.workspace)
    if (!repo) return { ...empty, error: '当前工作区不是 Git 仓库。在终端里执行 git init 并提交一次之后，这里会显示改动。' }
    const branch = await currentBranch(info.workspace)
    // 没有 HEAD（空仓库）或没配上游时 upstreamInfo 自己会返回 null
    const upstream = await upstreamInfo(info.workspace)
    // "分支"视图比的是这条分支相对起点的已提交改动：工作树线程用它创建时的分支，其它线程用上游
    const base = info.worktree?.base ?? upstream?.upstream ?? null
    if (scope === 'branch' && !base) {
      return { ...empty, branch, upstream: null, ahead: null, behind: null, base: null, error: '没有可对比的基点：这个线程不是工作树，当前分支也没有上游。' }
    }
    const { files, base: usedBase } = await getReviewDiff(repo, scope, scope === 'branch' ? base : null)
    return { scope, branch, upstream: upstream?.upstream ?? null, ahead: upstream?.ahead ?? null, behind: upstream?.behind ?? null, base: usedBase, files }
  })

  handle(trusted, 'review:hunk', async (sessionId: string, action: ReviewHunkAction, path: string, hunkId: string) => {
    if (!HUNK_ACTIONS.includes(action)) throw new Error(`不支持的操作：${action}`)
    const repo = await repoOf(sessionId)
    const file = requireString(path, '文件')
    const hunk = requireString(hunkId, '改动块')
    const backup = backupDirOf(sessionId)
    if (action === 'stage') await stageHunk(repo, file, hunk)
    else if (action === 'unstage') await unstageHunk(repo, file, hunk)
    else if (action === 'revert') await revertHunk(repo, file, hunk, backup)
    else await revertStagedHunk(repo, file, hunk, backup)
    return true
  })

  handle(trusted, 'review:file', async (sessionId: string, action: ReviewFileAction, path: string) => {
    if (!FILE_ACTIONS.includes(action)) throw new Error(`不支持的操作：${action}`)
    const repo = await repoOf(sessionId)
    const file = requireString(path, '文件')
    if (action === 'stage') await stageFile(repo, file)
    else if (action === 'unstage') await unstageFile(repo, file)
    else await revertFile(repo, file, backupDirOf(sessionId))
    return true
  })

  handle(trusted, 'review:all', async (sessionId: string, action: ReviewAllAction) => {
    if (!ALL_ACTIONS.includes(action)) throw new Error(`不支持的操作：${action}`)
    const repo = await repoOf(sessionId)
    if (action === 'stage') await stageAll(repo)
    else if (action === 'unstage') await unstageAll(repo)
    else await revertAll(repo, backupDirOf(sessionId))
    return true
  })

  handle(trusted, 'review:commit', async (sessionId: string, message: string) =>
    commit(await repoOf(sessionId), requireString(message, '提交信息'))
  )

  handle(trusted, 'review:push', async (sessionId: string) => {
    const branch = await push(await repoOf(sessionId))
    return { branch }
  })

  /** 把工作树分支合并进主检出当前所在的分支 */
  handle(trusted, 'review:merge', async (sessionId: string) => {
    const info = ctx.runs.requireWorkspace(sessionId)
    if (!info.worktree) throw new Error('只有工作树线程需要合并；本地模式的改动本来就在主检出里。')
    if ((await dirtyCount(info.worktree.path)) > 0) throw new Error('工作树里还有未提交的改动：先提交或放弃，再合并。')
    const target = await mergeBranch(info.worktree.root, info.worktree.branch)
    return { target }
  })

  handle(trusted, 'review:commits', async (sessionId: string) => recentCommits(await repoOf(sessionId), 8))

  /** 删除工作树之前给界面看的：有多少没提交的文件、多少没合并的提交 */
  handle(trusted, 'worktree:inspect', async (sessionId: string) => {
    const info = ctx.runs.requireWorkspace(sessionId)
    if (!info.worktree) return { dirty: 0, unmerged: 0 }
    const unmerged = await unmergedCount(info.worktree.root, info.worktree.branch, info.worktree.base).catch(() => 0)
    return { dirty: await dirtyCount(info.worktree.path), unmerged }
  })

  handle(trusted, 'worktree:remove', async (sessionId: string, deleteBranch: boolean) => {
    const info = ctx.runs.requireWorkspace(sessionId)
    if (!info.worktree) throw new Error('这个线程没有工作树')
    if (ctx.runs.isRunning(sessionId)) throw new Error('线程还在运行，先停止它再清理工作树。')
    await removeWorktree(info.worktree.root, info.worktree.path, info.worktree.branch, Boolean(deleteBranch))
    ctx.store.update(sessionId, { meta: { worktree: undefined, isolation: 'local' } })
    // 这个任务从此回到本地模式：让界面把徽标和输入框改过来
    ctx.runs.announce(sessionId)
    return true
  })
}
