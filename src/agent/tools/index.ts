import { execFile } from 'node:child_process'
import { readdir, readFile, stat, writeFile, mkdir, copyFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { join, resolve, relative, sep } from 'node:path'
import type { Tool } from '../types'

const MAX_OUTPUT = 30_000 // 单次工具输出上限，防止撑爆上下文
const IGNORED_DIRS = new Set(['node_modules', '.git', 'out', 'dist', '.next', '__pycache__'])

function truncate(text: string): string {
  return text.length > MAX_OUTPUT
    ? text.slice(0, MAX_OUTPUT) + `\n…[已截断，共 ${text.length} 字符]`
    : text
}

/**
 * 危险命令拦截（借鉴 Claude Code / Codex 的 deny > ask > allow）：
 * 审批只决定「问不问」，这一层决定「能不能」——即使开了自动批准，
 * 高危命令也直接拒绝，模型改用安全写法，用户确需执行时自己在终端跑。
 * 返回拦截原因，安全则返回 null。
 */
const DANGEROUS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\brm\s+(-[a-z]*[rf][a-z]*\s+)+((\/|~|\$HOME|\.\.)(\s|\/|$|\*)|\.(\s|$|\*)|\.\/\*)/i, reason: '递归删除根目录/主目录/上级目录' },
  { pattern: /\brm\s+(-[a-z]*[rf][a-z]*\s+)+\.git(\s|\/|$)/i, reason: '删除 .git 仓库数据' },
  { pattern: /\b(del|rd|rmdir)\b[^|&;]*\/s[^|&;]*[a-z]:\\/i, reason: 'Windows 递归删除整盘目录' },
  { pattern: /\bformat\s+[a-z]:/i, reason: '格式化磁盘' },
  { pattern: /\bmkfs(\.\w+)?\b/i, reason: '格式化文件系统' },
  { pattern: /\bdd\b[^|&;]*\bof=\/dev\//i, reason: 'dd 直接写块设备' },
  { pattern: />\s*\/dev\/(sd|nvme|hd|disk)/i, reason: '重定向写块设备' },
  { pattern: /\b(shutdown|reboot|halt|poweroff)\b/i, reason: '关机/重启系统' },
  { pattern: /:\s*\(\s*\)\s*\{[^}]*:\s*\|\s*:/, reason: 'fork 炸弹' },
  { pattern: /\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(ba)?sh\b/i, reason: '下载脚本直接管道执行（curl | sh）' },
  { pattern: /\bgit\s+push\b[^|&;]*(\s--force\b|\s-f\b|\s--force-with-lease\b)/i, reason: 'git 强制推送会覆盖远程历史' },
  { pattern: /\bchmod\s+(-R\s+)?777\s+\//i, reason: '对根目录递归开放全部权限' },
  { pattern: /(\.ssh\/|\.aws\/credentials|id_rsa|id_ed25519|\.gnupg\/)/i, reason: '读取 SSH/云凭据等敏感文件' },
  { pattern: /(^|[\s'"/])\.env(?!\.example\b|\.sample\b|\.template\b)([\s'";|&]|$)/i, reason: '读取 .env 密钥文件（.env.example 除外）' }
]

export function checkDangerousCommand(command: string): string | null {
  const normalized = command.replace(/\s+/g, ' ').trim()
  for (const rule of DANGEROUS) {
    if (rule.pattern.test(normalized)) return rule.reason
  }
  return null
}

/** 路径沙箱：所有文件操作必须落在工作区内，防止 agent 读写系统文件 */
export function resolveInWorkspace(workspace: string, target: string): string {
  const abs = resolve(workspace, target)
  const rel = relative(resolve(workspace), abs)
  if (rel.startsWith('..' + sep) || rel === '..') {
    throw new Error(`路径越界，禁止访问工作区外文件: ${target}`)
  }
  return abs
}

async function walk(dir: string, base: string, out: string[], limit: number): Promise<void> {
  if (out.length >= limit) return
  const entries = await readdir(dir, { withFileTypes: true })
  for (const e of entries) {
    if (out.length >= limit) return
    if (e.isDirectory()) {
      if (!IGNORED_DIRS.has(e.name)) await walk(join(dir, e.name), base, out, limit)
    } else {
      out.push(relative(base, join(dir, e.name)))
    }
  }
}

function git(workspace: string, args: string[]): Promise<string> {
  return new Promise((resolvePromise) => {
    execFile('git', args, { cwd: workspace, timeout: 30_000, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolvePromise(err ? `git 失败: ${stderr || err.message}` : truncate(stdout) || '(无改动)')
    })
  })
}

async function checkpoint(workspace: string, abs: string): Promise<void> {
  try {
    const rel = relative(resolve(workspace), abs)
    const dest = join(workspace, '.tuforge-checkpoints', new Date().toISOString().replace(/[:.]/g, '-'), rel)
    await mkdir(dirname(dest), { recursive: true })
    await copyFile(abs, dest)
  } catch { /* 新文件无备份 */ }
}

export function createTools(workspace: string): Tool[] {
  return [
    {
      name: 'update_plan',
      description: '更新任务计划清单。复杂任务先列计划，每完成一步更新状态。',
      parameters: { type: 'object', properties: { steps: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, status: { type: 'string', enum: ['pending','doing','done'] } } } } }, required: ['steps'] },
      requiresApproval: false,
      execute: async (args) => {
        const steps = args.steps as Array<{title:string;status:string}>
        const icon = { pending: '⬜', doing: '🔄', done: '✅' } as Record<string,string>
        return '计划更新:\n' + steps.map((x)=>`${icon[x.status]??'⬜'} ${x.title}`).join('\n')
      }
    },
    {
      name: 'list_files',
      description: '列出工作区文件（递归，自动跳过 node_modules/.git 等）。先用它了解项目结构。',
      parameters: { type: 'object', properties: { dir: { type: 'string', description: '子目录，默认根目录' } } },
      requiresApproval: false,
      execute: async (args) => {
        const dir = resolveInWorkspace(workspace, String(args.dir ?? '.'))
        const files: string[] = []
        await walk(dir, resolve(workspace), files, 500)
        return truncate(files.join('\n') || '(空目录)')
      }
    },
    {
      name: 'read_file',
      description: '读取文件内容，可指定行范围。改文件前先读。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          start_line: { type: 'number' },
          end_line: { type: 'number' }
        },
        required: ['path']
      },
      requiresApproval: false,
      execute: async (args) => {
        const abs = resolveInWorkspace(workspace, String(args.path))
        const info = await stat(abs)
        if (info.size > 1_000_000) throw new Error('文件过大（>1MB），请指定行范围分段读')
        const lines = (await readFile(abs, 'utf8')).split('\n')
        const start = Math.max(1, Number(args.start_line ?? 1))
        const end = Math.min(lines.length, Number(args.end_line ?? lines.length))
        return truncate(
          lines.slice(start - 1, end).map((l, i) => `${start + i}\t${l}`).join('\n')
        )
      }
    },
    {
      name: 'grep',
      description: '在工作区搜索代码（正则），返回 文件:行号:内容。找定义、找引用用它。',
      parameters: {
        type: 'object',
        properties: { pattern: { type: 'string' }, glob: { type: 'string', description: '如 *.ts' } },
        required: ['pattern']
      },
      requiresApproval: false,
      execute: async (args) => {
        const pattern = new RegExp(String(args.pattern))
        const files: string[] = []
        await walk(resolve(workspace), resolve(workspace), files, 2000)
        const hits: string[] = []
        for (const f of files) {
          if (hits.length >= 100) break
          if (args.glob && !f.endsWith(String(args.glob).replace('*', ''))) continue
          try {
            const lines = (await readFile(join(workspace, f), 'utf8')).split('\n')
            lines.forEach((l, i) => {
              if (pattern.test(l) && hits.length < 100) hits.push(`${f}:${i + 1}: ${l.trim()}`)
            })
          } catch { /* 二进制或不可读，跳过 */ }
        }
        return truncate(hits.join('\n') || '(无匹配)')
      }
    },
    {
      name: 'edit_file',
      description: '精确替换文件中的一段文本。old_text 必须在文件中唯一出现。',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' } },
        required: ['path', 'old_text', 'new_text']
      },
      requiresApproval: true,
      execute: async (args) => {
        const abs = resolveInWorkspace(workspace, String(args.path))
        const content = await readFile(abs, 'utf8')
        const oldText = String(args.old_text)
        const count = content.split(oldText).length - 1
        if (count === 0) throw new Error('old_text 在文件中不存在，请先 read_file 确认内容')
        if (count > 1) throw new Error(`old_text 出现 ${count} 次不唯一，请提供更多上下文`)
        await checkpoint(workspace, abs)
        await writeFile(abs, content.replace(oldText, String(args.new_text)), 'utf8')
        return `已编辑 ${args.path}`
      }
    },
    {
      name: 'write_file',
      description: '创建新文件或整体覆写文件。新建文件用它，改现有文件优先 edit_file。',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, content: { type: 'string' } },
        required: ['path', 'content']
      },
      requiresApproval: true,
      execute: async (args) => {
        const abs = resolveInWorkspace(workspace, String(args.path))
        await checkpoint(workspace, abs)
        await mkdir(dirname(abs), { recursive: true }) // 新建嵌套路径时自动建父目录
        await writeFile(abs, String(args.content), 'utf8')
        return `已写入 ${args.path}（${String(args.content).length} 字符）`
      }
    },
    {
      name: 'git_status',
      description: '查看 git 状态：当前分支、改动文件。开始任务和改完后都看一眼。',
      parameters: { type: 'object', properties: {} },
      requiresApproval: false,
      execute: async () => git(workspace, ['status', '--short', '--branch'])
    },
    {
      name: 'git_diff',
      description: '查看未提交的改动 diff。汇报改了什么、检查改动用它。',
      parameters: { type: 'object', properties: { path: { type: 'string', description: '只看某文件' } } },
      requiresApproval: false,
      execute: async (args) =>
        git(workspace, args.path ? ['diff', '--', String(args.path)] : ['diff'])
    },
    {
      name: 'run_command',
      description: '在工作区执行命令（如跑测试、构建）。有超时、输出截断和危险命令拦截（rm -rf /、curl|sh、git 强推、读 .env/.ssh 等直接拒绝）。',
      parameters: {
        type: 'object',
        properties: { command: { type: 'string' }, timeout_ms: { type: 'number' } },
        required: ['command']
      },
      requiresApproval: true,
      execute: async (args) => {
        const danger = checkDangerousCommand(String(args.command))
        if (danger) {
          throw new Error(`危险命令已拦截：${danger}。请改用更安全的写法；确需执行请让用户在终端手动运行。`)
        }
        const timeout = Math.min(Number(args.timeout_ms ?? 60_000), 300_000)
        return new Promise((resolvePromise) => {
          execFile(
            process.platform === 'win32' ? 'cmd.exe' : '/bin/sh',
            process.platform === 'win32' ? ['/c', String(args.command)] : ['-c', String(args.command)],
            { cwd: workspace, timeout, maxBuffer: 10 * 1024 * 1024 },
            (err, stdout, stderr) => {
              const out = truncate([stdout, stderr].filter(Boolean).join('\n'))
              resolvePromise(err ? `退出码非零。输出:\n${out}` : out || '(无输出，执行成功)')
            }
          )
        })
      }
    }
  ]
}
