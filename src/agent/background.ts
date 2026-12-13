// 后台任务：跑长驻命令（开发服务器、watch 模式）而不阻塞 agent 循环。
// 输出在内存里环形缓存，agent 用 read_output 轮询增量，终端面板用 onData 实时显示。
import { execFile, spawn, type ChildProcessByStdio } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Readable } from 'node:stream'
import type { TaskSnapshot } from '../shared/types'

interface Task extends TaskSnapshot {
  pid?: number | undefined
  output: string
  /** 已被读取到的位置 */
  cursor: number
}

export interface TaskOutput {
  output: string
  running: boolean
  exitCode: number | null
}

/** 每个任务最多缓存的输出字符数 */
const MAX_BUFFER = 200_000
/** 单次 read_output 最多返回的字符数 */
const MAX_READ = 8000
const MAX_WAIT = 15_000

const isWin = process.platform === 'win32'

/** 结束进程后最多等这么久让它真正退出 */
const STOP_TIMEOUT = 5000

async function waitUntil(done: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!done() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50))
}

/**
 * Windows 上优先用 Git 自带的 bash。
 * 模型是按 POSIX 习惯写命令的（ls / find / grep / 2>/dev/null / | head），
 * 交给 cmd.exe 会成片失败：`find` 会命中去 C:\Windows\System32\find.exe（那是查字符串的另一个程序），
 * `2>/dev/null` 会被 cmd 当成非法路径报"系统找不到指定的路径"。一次探索要白白浪费好几轮。
 * Git 未必装在默认位置（这台机器就在 D:\Git），所以在 PATH 里挨个找 bash.exe；找不到就退回 cmd，行为不变。
 */
let winShell: string | null | undefined
function resolveWinShell(): string | null {
  if (winShell !== undefined) return winShell
  const dirs = (process.env.PATH ?? '').split(';').filter(Boolean)
  const candidates = [
    process.env.TUFORGE_SHELL,
    ...dirs.map((dir) => join(dir, 'bash.exe')),
    join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe'),
    join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Git', 'bin', 'bash.exe'),
    join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Git', 'bin', 'bash.exe')
  ].filter((p): p is string => Boolean(p))
  winShell = candidates.find((p) => existsSync(p)) ?? null
  return winShell
}

/**
 * 用系统的 shell 启动一条命令字符串。
 * 注意必须走 shell，不能 execFile('cmd.exe', ['/c', command])：
 * 那样 Node 会按自己的规则把参数里的引号转义成 \"，而 cmd.exe 不认，带引号的命令（如 node -e "..."）会直接坏掉。
 * shell: true 时 Node 按 cmd.exe /d /s /c "<命令>" 的规范拼命令行，引号原样保留。
 */
export function spawnShell(
  command: string,
  options: { cwd?: string; stdio: ['ignore', 'pipe', 'pipe'] }
): ChildProcessByStdio<null, Readable, Readable> {
  return spawn(command, {
    cwd: options.cwd,
    shell: isWin ? (resolveWinShell() ?? true) : true,
    windowsHide: true,
    // POSIX 下单独进程组，才能整组结束
    detached: !isWin,
    stdio: options.stdio
  })
}

/** 结束进程树。Windows 上只杀 cmd.exe 会留下孤儿子进程（端口被占着），必须 /T */
export function killTree(pid: number | undefined): void {
  if (!pid) return
  if (isWin) {
    execFile('taskkill', ['/pid', String(pid), '/T', '/F'], () => { /* 进程可能已退出 */ })
  } else {
    const send = (signal: NodeJS.Signals): void => {
      try {
        process.kill(-pid, signal)
      } catch {
        try {
          process.kill(pid, signal)
        } catch { /* 已退出 */ }
      }
    }
    send('SIGTERM')
    // 有些进程忽略 SIGTERM（或 shell 死了子进程还占着管道），2 秒后强制结束整组
    setTimeout(() => send('SIGKILL'), 2000).unref()
  }
}

export class BackgroundTasks {
  private tasks = new Map<number, Task>()
  private nextId = 1
  /** 有新输出时回调 */
  onData: ((task: TaskSnapshot, chunk: string) => void) | null = null
  /** 任务结束时回调 */
  onEnd: ((task: TaskSnapshot) => void) | null = null

  start(command: string, cwd: string): TaskSnapshot {
    const child = spawnShell(command, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    const task: Task = {
      id: this.nextId++,
      command,
      running: true,
      exitCode: null,
      startedAt: Date.now(),
      pid: child.pid,
      output: '',
      cursor: 0
    }
    this.tasks.set(task.id, task)

    const finish = (code: number): void => {
      if (!task.running) return
      task.running = false
      task.exitCode = code
      this.onEnd?.(this.snapshot(task))
    }
    const push = (chunk: Buffer | string): void => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      task.output += text
      if (task.output.length > MAX_BUFFER) {
        const cut = task.output.length - MAX_BUFFER
        task.output = task.output.slice(cut)
        task.cursor = Math.max(0, task.cursor - cut)
      }
      this.onData?.(this.snapshot(task), text)
    }
    child.stdout.on('data', push)
    child.stderr.on('data', push)
    child.on('error', (err) => {
      push(`\n[启动失败] ${err.message}\n`)
      finish(-1)
    })
    child.on('exit', (code) => finish(code ?? -1))
    return this.snapshot(task)
  }

  list(): TaskSnapshot[] {
    return [...this.tasks.values()].map((t) => this.snapshot(t)).reverse()
  }

  /** 读取自上次读取以来的新输出（可能为空串）；没有新输出且仍在运行时最多等 waitMs 毫秒 */
  async read(id: number, waitMs = 0): Promise<TaskOutput | null> {
    const task = this.tasks.get(id)
    if (!task) return null
    const deadline = Date.now() + Math.min(Math.max(waitMs, 0), MAX_WAIT)
    while (task.running && task.output.length <= task.cursor && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 150))
    }
    const output = task.output.slice(task.cursor, task.cursor + MAX_READ)
    task.cursor += output.length
    return { output, running: task.running, exitCode: task.exitCode }
  }

  /** 某个任务到目前为止的全部输出。给终端面板用：不动 agent 的读取位置 */
  dump(id: number): string {
    return this.tasks.get(id)?.output ?? ''
  }

  /** 清掉已经结束的任务记录，返回清掉的条数 */
  clearFinished(): number {
    let removed = 0
    for (const [id, task] of this.tasks) {
      if (task.running) continue
      this.tasks.delete(id)
      removed++
    }
    return removed
  }

  /** 结束任务，等进程真正退出后才返回。任务不存在或已结束返回 false */
  async stop(id: number): Promise<boolean> {
    const task = this.tasks.get(id)
    if (!task || !task.running) return false
    killTree(task.pid)
    await waitUntil(() => !task.running, STOP_TIMEOUT)
    return true
  }

  /** 应用退出时调用，避免留下孤儿开发服务器 */
  async stopAll(): Promise<void> {
    const running = [...this.tasks.values()].filter((t) => t.running)
    for (const task of running) killTree(task.pid)
    await waitUntil(() => running.every((t) => !t.running), STOP_TIMEOUT)
  }

  private snapshot(task: Task): TaskSnapshot {
    const { id, command, running, exitCode, startedAt } = task
    return { id, command, running, exitCode, startedAt }
  }
}
