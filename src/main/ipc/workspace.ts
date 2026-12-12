// 工作区相关的 IPC：文件树、读文件、分支、检查点回滚。全部按线程解析它自己的目录。
import { cpSync, existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { WorkspaceInfo } from '../../shared/types'
import { resolveInWorkspace } from '../../agent/tools'
import { currentBranch, localBranches, repoRoot } from '../../agent/git'
import type { AppContext } from '../context'
import { handle, requireString, trustMainWindow } from './util'

const SKIP_DIRS = new Set(['node_modules', '.git', 'out', 'dist', 'release', '.tuforge-checkpoints'])
const MAX_PREVIEW_CHARS = 60_000

function listFiles(workspace: string): string[] {
  const out: string[] = []
  const walk = (dir: string, depth: number): void => {
    if (depth > 3 || out.length > 300) return
    let names: string[]
    try {
      names = readdirSync(dir)
    } catch {
      return
    }
    for (const name of names) {
      if (out.length > 300) return
      if (SKIP_DIRS.has(name)) continue
      const full = join(dir, name)
      try {
        // 一律用 /：Windows 上拼出来的是反斜杠，界面和 Agent 拿到的东西要统一
        const rel = full.slice(workspace.length + 1).replace(/\\/g, '/')
        if (statSync(full).isDirectory()) {
          out.push(`${rel}/`)
          walk(full, depth + 1)
        } else out.push(rel)
      } catch { /* 跳过 */ }
    }
  }
  if (existsSync(workspace)) walk(workspace, 0)
  return out
}

function readWithin(workspace: string, rel: string): string {
  const full = resolveInWorkspace(workspace, rel)
  if (statSync(full).isDirectory()) return '（目录）'
  const buf = readFileSync(full)
  if (buf.includes(0)) return '（二进制文件，不预览）'
  return buf.toString('utf8').slice(0, MAX_PREVIEW_CHARS)
}

export function registerWorkspaceIpc(ctx: AppContext): void {
  const trusted = trustMainWindow(ctx.getWindow)

  handle(trusted, 'workspace:info', async (sessionId: string): Promise<WorkspaceInfo> => {
    const info = ctx.runs.requireWorkspace(requireString(sessionId, '线程'))
    const repo = await repoRoot(info.workspace)
    return {
      ...info,
      repo,
      branch: repo ? await currentBranch(info.workspace) : null
    }
  })

  handle(trusted, 'workspace:files', (sessionId: string) => listFiles(ctx.runs.requireWorkspace(sessionId).workspace))

  handle(trusted, 'workspace:read', (sessionId: string, rel: string) => readWithin(ctx.runs.requireWorkspace(sessionId).workspace, requireString(rel, '文件路径')))

  handle(trusted, 'workspace:branches', async (sessionId: string) => {
    const root = ctx.runs.requireWorkspace(sessionId).root
    const repo = await repoRoot(root)
    if (!repo) throw new Error('当前工作区不是 Git 仓库')
    return localBranches(repo)
  })

  /** 回滚到最近一次检查点。检查点现在存在应用数据目录里；旧版本存在工作区的 .tuforge-checkpoints，找不到新的时退回去找它 */
  handle(trusted, 'checkpoint:restore', async (sessionId: string) => {
    const info = ctx.runs.requireWorkspace(sessionId)
    const dirs = [ctx.runs.checkpointDirOf(info.workspace), join(info.workspace, '.tuforge-checkpoints')]
    for (const base of dirs) {
      if (!existsSync(base)) continue
      const stamps = readdirSync(base).sort()
      if (!stamps.length) continue
      const latest = stamps[stamps.length - 1]
      cpSync(join(base, latest), info.workspace, { recursive: true })
      return `已回滚到检查点 ${latest}`
    }
    return '暂无检查点'
  })
}
