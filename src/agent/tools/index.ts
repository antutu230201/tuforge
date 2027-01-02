import { execFile } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { readdir, readFile, stat, writeFile, mkdir, copyFile, open } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import type { Dirent } from 'node:fs'
import { dirname, isAbsolute, join, resolve, relative, sep } from 'node:path'
import type { Tool } from '../types'
import { isLocalUrl } from '../../shared/local-url'
import { killTree, spawnShell } from '../background'
import type { BackgroundTasks } from '../background'
import { fetchUrl } from '../fetch-url'
import type { FetchUrlOptions } from '../fetch-url'
import { applyNotebookEdit, isNotebookPath, parseNotebook, renderNotebook, serializeNotebook } from '../notebook'

const MAX_OUTPUT = 30_000 // 单次工具输出上限，防止撑爆上下文
// 遍历时要跳过的目录：除了构建产物，还要挡住系统目录和回收站。
// 工作区设成盘符根目录时（D:\），这些目录排在前面，grep 会一路读 dll、.pak 和回收站里的旧文件，
// 一次探索就能把 2000 个文件的额度耗光，还返回一堆二进制乱码。
const IGNORED_DIRS = new Set([
  'node_modules', '.git', 'out', 'dist', '.next', '__pycache__', '.tuforge-checkpoints',
  '$RECYCLE.BIN', 'System Volume Information', 'Recovery',
  'Windows', 'Windows.old', 'Program Files', 'Program Files (x86)', 'ProgramData', 'AppData',
  'venv', '.venv', '.cache', 'vendor', 'target'
])

export interface ToolOptions {
  /** 检查点备份目录；不传则放在工作区内的 .tuforge-checkpoints */
  checkpointDir?: string
  /** 后台任务管理器；提供后 run_command 支持 background 模式 */
  background?: BackgroundTasks
  /** 在内置浏览器里打开地址；不提供则 open_preview 提示不可用 */
  openPreview?: (url: string) => void
  /** fetch_url 的测试注入（假 fetch / DNS）；生产环境不传 */
  fetchUrl?: FetchUrlOptions
}

/**
 * 新建 JS 文件时检查模块风格对不对得上，给模型一句能自纠的提示。
 * 背景：评估题 create-file 多个模型挂在这里——没有 package.json 的目录里写 ESM export，
 * Node 按 CommonJS 加载直接报错，模型却以为写完了。
 */
export function moduleStyleHint(path: string, content: string, packageType: string | undefined): string {
  const usesEsm = /^\s*export\s+(default|const|let|var|function|class|\{)/m.test(content)
  const usesCjs = /module\.exports|exports\.[A-Za-z_$]/.test(content)
  if (path.endsWith('.mjs') && usesCjs) return '\n提醒：.mjs 是 ESM 文件，module.exports 在这里不能用，改用 export。'
  if (path.endsWith('.cjs') && usesEsm) return '\n提醒：.cjs 是 CommonJS 文件，export 语法不能用，改用 module.exports。'
  if (path.endsWith('.js') && usesEsm && packageType !== 'module') {
    return '\n提醒：这个目录的 package.json 没写 "type": "module"（或没有 package.json），.js 会按 CommonJS 加载，' +
      'export 语法会报错。改用 module.exports 导出，或者先确认项目就是 ESM 再改 package.json。改完用 node -e "require(\'./文件\')" 验证能加载。'
  }
  if (path.endsWith('.js') && usesCjs && packageType === 'module') {
    return '\n提醒：这个项目的 package.json 写了 "type": "module"，.js 按 ESM 加载，module.exports 不能用，改用 export。'
  }
  return ''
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

function truncate(text: string): string {
  return text.length > MAX_OUTPUT
    ? text.slice(0, MAX_OUTPUT) + `\n…[已截断，共 ${text.length} 字符]`
    : text
}

/** read_file 不指定范围时一次最多返回的行数（借鉴 Claude Code Read 的默认 2000 行窗口） */
const READ_DEFAULT_LINES = 2000

/**
 * 凭据类文件：run_command 早就拦 cat .env / .ssh，但 read_file 和 grep 不走审批，
 * 以前能直接把密钥读进上下文（再经模型请求发出去）。同一条 deny 规则补到这两处；
 * .env.example 这类模板文件不含真密钥，放行。
 */
export function isSensitiveRelPath(rel: string): boolean {
  const parts = rel.replace(/\\/g, '/').split('/').filter(Boolean)
  const base = (parts[parts.length - 1] ?? '').toLowerCase()
  if (parts.some((p) => ['.ssh', '.aws', '.gnupg'].includes(p.toLowerCase()))) return true
  if (/^id_(rsa|ed25519|ecdsa|dsa)$/.test(base)) return true
  if (base === '.env') return true
  if (base.startsWith('.env.') && !/\.(example|sample|template)$/.test(base)) return true
  return false
}

/** read_file 的行号参数：给了就必须是正整数，写错直接报错让模型改，不要静默返回空内容 */
function positiveLineArg(value: unknown, name: string): number | undefined {
  if (value === undefined || value === null) return undefined
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1) throw new Error(`${name} 必须是正整数（从 1 开始数行），收到的是 ${String(value)}`)
  return n
}

/**
 * grep 的上下文行数参数：给了就必须是非负整数（0=这一侧不要上下文），最多 10 行封顶。
 * 以前 context_lines 写错（负数/小数/非数字）会静默当 0，模型以为带了上下文、其实没有，
 * 还会照着缺上下文的结果下结论；现在和 head_limit/offset 一样直接报错让模型改。
 */
function contextLinesArg(value: unknown, name: string): number | undefined {
  if (value === undefined || value === null) return undefined
  const n = Number(value)
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name} 必须是非负整数（带几行上下文，0=不带），收到的是 ${String(value)}`)
  return Math.min(10, n)
}

/** 路径沙箱：所有文件操作必须落在工作区内，防止 agent 读写系统文件 */
export function resolveInWorkspace(workspace: string, target: string): string {
  const abs = resolve(workspace, target)
  const rel = relative(resolve(workspace), abs)
  // Windows 上跨盘符时 relative() 返回绝对路径而不是 .. 开头，必须单独拦截
  if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) {
    throw new Error(`路径越界，禁止访问工作区外文件: ${target}`)
  }
  return abs
}

async function walk(
  dir: string, base: string, out: string[], limit: number, inherited?: GitignoreRule[]
): Promise<void> {
  if (out.length >= limit) return
  // 起点是子目录时，工作区根到它父目录的 .gitignore 照样生效（规则按相对根的路径判断）；
  // 起点目录本身不查——模型明确指定要看的目录不该被根目录一条规则整段挡掉。
  const rules = [
    ...(inherited ?? await ancestorGitignoreRules(base, dir)),
    ...await loadGitignore(dir, relative(base, dir).replace(/\\/g, '/'))
  ]
  let entries: Dirent[]
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return // 无权限或已删除的目录，跳过
  }
  for (const e of entries) {
    if (out.length >= limit) return
    const rel = relative(base, join(dir, e.name))
    const relPosix = rel.replace(/\\/g, '/')
    if (e.isDirectory()) {
      if (!IGNORED_DIRS.has(e.name) && !isGitignored(rules, relPosix, true)) {
        await walk(join(dir, e.name), base, out, limit, rules)
      }
    } else if (!isGitignored(rules, relPosix, false)) {
      out.push(rel)
    }
  }
}

/**
 * glob 模式转正则（借鉴 Claude Code 的 Glob）：** 跨目录、* 不跨目录、? 单字符、{a,b} 二选一。
 * 模式里没有 / 时按文件名匹配任意深度（如 *.ts），这样 grep 的 glob 参数和 glob 工具共用一套规则；
 * 以前 grep 的 glob 只做后缀比较，src/*.ts 这种写法会静默匹配不到任何文件。
 */
export function globToRegExp(pattern: string): RegExp {
  const pat = pattern.replace(/\\/g, '/').replace(/^\.\//, '')
  let re = ''
  for (let i = 0; i < pat.length; i++) {
    const c = pat[i]
    if (c === '*') {
      if (pat[i + 1] === '*') {
        // **/ 匹配零个或多个目录层级，单独 ** 匹配任意路径
        if (pat[i + 2] === '/') { re += '(?:[^/]+/)*'; i += 2 } else { re += '.*'; i += 1 }
      } else re += '[^/]*'
    } else if (c === '?') re += '[^/]'
    else if (c === '[') {
      // [abc] / [a-z] / [!a] 字符类（glob 与 .gitignore 都支持）；没闭合就按字面 [
      const end = pat.indexOf(']', i + 2)
      if (end < 0) re += '\\['
      else {
        let inner = pat.slice(i + 1, end)
        const negate = inner.startsWith('!') || inner.startsWith('^')
        if (negate) inner = inner.slice(1)
        re += `[${negate ? '^' : ''}${inner.replace(/\\/g, '\\\\')}]`
        i = end
      }
    } else if (c === '{') {
      const end = pat.indexOf('}', i)
      if (end < 0) re += '\\{'
      else {
        re += '(?:' + pat.slice(i + 1, end).split(',').map((s) => s.replace(/[.*+^$()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')).join('|') + ')'
        i = end
      }
    } else re += c.replace(/[.*+^$()|[\]\\]/g, '\\$&')
  }
  return new RegExp(pat.includes('/') ? `^${re}$` : `(^|/)${re}$`)
}

/**
 * .gitignore 规则（借鉴 Claude Code Grep 背后的 ripgrep：搜索和列文件都尊重 .gitignore）。
 * 以前只跳写死的目录名，项目自己忽略的构建产物、日志、生成代码照样被 list_files/glob/grep
 * 扫一遍：白占扫描上限、把无关内容塞进上下文，grep 还可能命中生成文件里的旧代码误导模型。
 * 支持根目录与子目录的 .gitignore、! 放行、目录规则（build/）、锚定规则（/dist、docs/*.tmp）、
 * 无斜杠按任意层级文件名匹配（*.log）；后写的规则覆盖先写的，子目录规则覆盖根目录规则。
 * read_file 和 grep 明确指定单个文件时不受影响——点名要看的文件照常能看。
 */
export interface GitignoreRule {
  /** 这份 .gitignore 所在目录（工作区相对路径，根目录为空串） */
  base: string
  negate: boolean
  dirOnly: boolean
  exact: RegExp
  under: RegExp
}

export function parseGitignore(content: string, base = ''): GitignoreRule[] {
  const rules: GitignoreRule[] = []
  for (const rawLine of content.split('\n')) {
    let line = rawLine.replace(/\r$/, '').replace(/\s+$/, '')
    if (!line || line.startsWith('#')) continue
    let negate = false
    if (line.startsWith('\\#') || line.startsWith('\\!')) line = line.slice(1)
    else if (line.startsWith('!')) { negate = true; line = line.slice(1) }
    const dirOnly = line.endsWith('/')
    if (dirOnly) line = line.slice(0, -1)
    if (!line) continue
    // 中间带 / 或以 / 开头 = 锚定在 .gitignore 所在目录；否则任意层级同名都算
    const anchored = line.includes('/')
    if (line.startsWith('/')) line = line.slice(1)
    if (!line) continue
    let source = globToRegExp(line).source
    if (anchored && !line.includes('/')) source = source.replace('(^|\\/)', '^')
    source = source.replace(/\$$/, '')
    rules.push({
      base, negate, dirOnly,
      exact: new RegExp(`${source}$`),
      under: new RegExp(`${source}/.*$`)
    })
  }
  return rules
}

/** rel 是工作区相对路径（正斜杠）；最后一条命中的规则说了算，! 命中即放行 */
export function isGitignored(rules: GitignoreRule[], rel: string, isDir: boolean): boolean {
  let ignored = false
  for (const rule of rules) {
    let sub = rel
    if (rule.base) {
      if (!rel.startsWith(`${rule.base}/`)) continue
      sub = rel.slice(rule.base.length + 1)
    }
    // 目录规则（build/）不挡同名文件，只挡目录本身和它里面的东西
    const hit = rule.dirOnly
      ? (isDir ? rule.exact.test(sub) || rule.under.test(sub) : rule.under.test(sub))
      : rule.exact.test(sub) || rule.under.test(sub)
    if (hit) ignored = !rule.negate
  }
  return ignored
}

async function loadGitignore(dirAbs: string, baseRel: string): Promise<GitignoreRule[]> {
  try {
    const content = await readFile(join(dirAbs, '.gitignore'), 'utf8')
    return parseGitignore(content.slice(0, 1024 * 1024), baseRel === '.' ? '' : baseRel)
  } catch {
    return [] // 没有 .gitignore 或读不了，按没有规则走
  }
}

/** 起点在子目录时，先把根目录到起点父目录的 .gitignore 依次读进来 */
async function ancestorGitignoreRules(base: string, dir: string): Promise<GitignoreRule[]> {
  const rel = relative(base, dir).replace(/\\/g, '/')
  if (!rel || rel === '.') return []
  const parts = rel.split('/').filter(Boolean)
  const rules: GitignoreRule[] = []
  for (let i = 0; i < parts.length; i++) {
    rules.push(...await loadGitignore(join(base, ...parts.slice(0, i)), parts.slice(0, i).join('/')))
  }
  return rules
}

/**
 * grep 的 type 参数（借鉴 Claude Code Grep / ripgrep --type）：按语言/文件类型限定范围，
 * 模型不用自己拼 *.ts + *.tsx + *.mts 这种容易漏后缀的 glob。
 * 值是小写扩展名（不带点）；特殊文件名（Dockerfile 等）单独列在 names 里。
 * 类型名写错直接报错并列出支持的类型，不要静默返回「无匹配」让模型以为搜过了。
 */
const FILE_TYPES: Record<string, { exts: string[]; names?: string[] }> = {
  ts: { exts: ['ts', 'tsx', 'mts', 'cts'] },
  js: { exts: ['js', 'jsx', 'mjs', 'cjs'] },
  py: { exts: ['py', 'pyi'] },
  rust: { exts: ['rs'] },
  go: { exts: ['go'] },
  java: { exts: ['java'] },
  kotlin: { exts: ['kt', 'kts'] },
  scala: { exts: ['scala', 'sc'] },
  c: { exts: ['c', 'h'] },
  cpp: { exts: ['cpp', 'cxx', 'cc', 'hpp', 'hh', 'hxx'] },
  cs: { exts: ['cs'] },
  rb: { exts: ['rb', 'rake', 'gemspec'] },
  php: { exts: ['php'] },
  swift: { exts: ['swift'] },
  lua: { exts: ['lua'] },
  sh: { exts: ['sh', 'bash', 'zsh'] },
  html: { exts: ['html', 'htm'] },
  css: { exts: ['css', 'scss', 'sass', 'less'] },
  vue: { exts: ['vue'] },
  json: { exts: ['json', 'jsonc'] },
  yaml: { exts: ['yaml', 'yml'] },
  toml: { exts: ['toml'] },
  md: { exts: ['md', 'markdown'] },
  sql: { exts: ['sql'] },
  xml: { exts: ['xml'] },
  docker: { exts: ['dockerfile'], names: ['dockerfile'] },
  make: { exts: ['mk'], names: ['makefile', 'gnumakefile'] }
}
// 模型常写的别名，归一到上面的类型名
const FILE_TYPE_ALIASES: Record<string, string> = {
  typescript: 'ts', javascript: 'js', python: 'py', rs: 'rust', golang: 'go',
  kt: 'kotlin', 'c++': 'cpp', csharp: 'cs', ruby: 'rb', shell: 'sh', yml: 'yaml', markdown: 'md'
}

export function fileTypeMatcher(type: string): (relPath: string) => boolean {
  const key = FILE_TYPE_ALIASES[type.trim().toLowerCase()] ?? type.trim().toLowerCase()
  const def = FILE_TYPES[key]
  if (!def) {
    throw new Error(
      `type 不认识：${type}。支持的类型有 ${Object.keys(FILE_TYPES).join(' / ')}；` +
      '不在里面的文件类型请改用 glob 参数，如 glob="*.proto"'
    )
  }
  const exts = new Set(def.exts)
  const names = new Set(def.names ?? [])
  return (relPath: string) => {
    const base = relPath.replace(/\\/g, '/').split('/').pop()?.toLowerCase() ?? ''
    if (names.has(base)) return true
    const dot = base.lastIndexOf('.')
    // Dockerfile.dev 这类带后缀的特殊文件也算；普通无扩展名文件不算任何类型
    if (names.size && [...names].some((n) => base.startsWith(`${n}.`))) return true
    return dot > 0 && exts.has(base.slice(dot + 1))
  }
}

async function git(workspace: string, args: string[]): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    execFile('git', args, { cwd: workspace, timeout: 30_000, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`git 失败: ${stderr || err.message}`))
      else resolvePromise(truncate(stdout) || '(无改动)')
    })
  })
}

/**
 * git_show 的 ref 校验：只接受提交哈希、HEAD（可带 ~1/^2）、分支/标签名。
 * ref 是模型拼的，原样传给 git 的话，以 - 开头会被当选项（如 --output 写文件），
 * 带冒号的 HEAD:.env 能直接把某个文件在该提交里的内容读出来，绕过凭据拦截；
 * 格式不对直接报错让模型改，不要把原始参数透传给 git。
 */
export function gitShowRef(value: unknown): string {
  if (value === undefined || value === null || String(value).trim() === '') return 'HEAD'
  const ref = String(value).trim()
  const suffix = '([~^]\\d*)*'
  const ok = new RegExp(`^([0-9a-fA-F]{4,40}|HEAD${suffix}|[A-Za-z0-9][A-Za-z0-9._/-]*${suffix})$`).test(ref) &&
    !ref.includes('..') && !ref.includes('//') && !ref.endsWith('/') && !ref.endsWith('.') &&
    !ref.split('/').some((part) => part.startsWith('.') || part.endsWith('.lock'))
  if (!ok) {
    throw new Error(
      `ref 格式不对：${ref}。ref 只能填提交哈希（先用 git_log 看）、HEAD、HEAD~1 这类相对引用，或分支/标签名；` +
      '不要带 git 选项，也不要写 HEAD:文件 这种形式，看单个文件用 path 参数'
    )
  }
  return ref
}

/**
 * git_show 整次提交的 diff 里排除凭据类文件（理由同 read_file：不能把密钥读进上下文）。
 * 代价是 .env.example 这类模板在整次提交视图里也不显示，点名用 path 看它时不受影响。
 */
const GIT_SHOW_EXCLUDES = [
  ':(exclude).env', ':(exclude)**/.env', ':(exclude).env.*', ':(exclude)**/.env.*',
  ':(exclude).ssh/**', ':(exclude)**/.ssh/**', ':(exclude).aws/**', ':(exclude)**/.aws/**',
  ':(exclude).gnupg/**', ':(exclude)**/.gnupg/**',
  ...['id_rsa', 'id_ed25519', 'id_ecdsa', 'id_dsa'].flatMap((n) => [`:(exclude)${n}`, `:(exclude)**/${n}`])
]

async function checkpoint(dir: string, workspace: string, abs: string): Promise<void> {
  try {
    const rel = relative(resolve(workspace), abs)
    const dest = join(dir, new Date().toISOString().replace(/[:.]/g, '-'), rel)
    await mkdir(dirname(dest), { recursive: true })
    await copyFile(abs, dest)
  } catch { /* 新文件无备份 */ }
}

/**
 * 精确替换一段文本。replacement 用函数形式，避免 new_text 里的 $& $$ $` 被当成替换模式。
 * 文件是 CRLF 时，把模型给的 LF 换行对齐成 CRLF 再匹配。
 */
export function applyEditWithCount(
  content: string, oldText: string, newText: string, replaceAll = false
): { content: string; count: number } {
  if (!oldText) throw new Error('old_text 不能为空')
  const find = (needle: string): number => content.indexOf(needle)
  const count = (needle: string): number => content.split(needle).length - 1
  let needle = oldText
  if (find(needle) < 0 && content.includes('\r\n')) {
    const crlf = oldText.replace(/\r?\n/g, '\r\n')
    if (find(crlf) >= 0) {
      needle = crlf
      newText = newText.replace(/\r?\n/g, '\r\n')
    }
  }
  const hits = count(needle)
  if (hits === 0) throw new Error('old_text 在文件中不存在，请先 read_file 确认内容')
  if (hits > 1 && !replaceAll) {
    throw new Error(`old_text 出现 ${hits} 次不唯一，请提供更多上下文；确实要全部替换（如批量改名）时设 replace_all=true`)
  }
  // split/join 而不是 replaceAll：new_text 里的 $& $$ 不会被当成替换模式
  return { content: replaceAll ? content.split(needle).join(newText) : content.replace(needle, () => newText), count: hits }
}

export function applyEdit(content: string, oldText: string, newText: string, replaceAll = false): string {
  return applyEditWithCount(content, oldText, newText, replaceAll).content
}

export interface MultiEditStep { old_text: string; new_text: string; replace_all?: boolean }

/**
 * 同一个文件多处修改一次做完（借鉴 Claude Code 的 MultiEdit）：
 * 先在内存里按顺序全部套一遍，任一处对不上就整体报错、文件一个字不动，
 * 不会出现改了一半的半成品；一次审批也比逐处 edit_file 省往返和上下文。
 * 后面的 old_text 按前面改完之后的内容匹配，所以能接力改同一段。
 */
export function applyMultiEdit(content: string, edits: unknown): { content: string; places: number } {
  if (!Array.isArray(edits) || edits.length === 0) {
    throw new Error('edits 必须是非空数组，每项是 {old_text, new_text}；只改一处用 edit_file')
  }
  if (edits.length > 20) throw new Error(`edits 一次最多 20 处，收到 ${edits.length} 处，请拆成两次`)
  let next = content
  let places = 0
  edits.forEach((raw, i) => {
    const step = raw as Partial<MultiEditStep> | null
    if (!step || typeof step.old_text !== 'string' || typeof step.new_text !== 'string') {
      throw new Error(`第 ${i + 1} 处 edits 格式不对：每项都要有字符串 old_text 和 new_text，文件未改动`)
    }
    try {
      const applied = applyEditWithCount(next, step.old_text, step.new_text, step.replace_all === true)
      next = applied.content
      places += applied.count
    } catch (e) {
      throw new Error(`第 ${i + 1} 处修改失败（共 ${edits.length} 处，文件未改动）：${e instanceof Error ? e.message : String(e)}`)
    }
  })
  return { content: next, places }
}

/**
 * grep 多行匹配（借鉴 Claude Code Grep 的 multiline，ripgrep -U）：
 * 默认逐行搜，跨行的函数签名、链式调用、JSX 属性搜不到，模型只能退回去整文件读。
 * multiline 时在整篇文本上匹配（pattern 里用 \n 或 [\s\S] 跨行，. 仍不跨行，和 ripgrep 一致），
 * 返回被命中覆盖到的行号集合（0 起），后面的上下文/计数/截断逻辑照常按行走。
 */
export function multilineMatchedLines(text: string, pattern: RegExp): Set<number> {
  const normalized = text.replace(/\r\n/g, '\n') // CRLF 文件里 pattern 写 \n 也能对上，行号不变
  const lineStarts = [0]
  for (let i = 0; i < normalized.length; i++) if (normalized[i] === '\n') lineStarts.push(i + 1)
  const lineOf = (offset: number): number => {
    let lo = 0
    let hi = lineStarts.length - 1
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      if (lineStarts[mid] <= offset) lo = mid
      else hi = mid - 1
    }
    return lo
  }
  const matched = new Set<number>()
  pattern.lastIndex = 0 // 同一个正则跨文件复用，上个文件的进度不能带过来
  let match: RegExpExecArray | null
  let guard = 0
  while ((match = pattern.exec(normalized)) !== null && guard++ < 5000) {
    const startLine = lineOf(match.index)
    // 命中末尾落在下一行行首时（pattern 以 \n 结尾），那一行本身没被覆盖，不算命中
    const endLine = lineOf(Math.max(match.index, match.index + match[0].length - 1))
    for (let i = startLine; i <= endLine; i++) matched.add(i)
    if (match[0].length === 0) pattern.lastIndex++ // 空匹配防死循环
  }
  return matched
}

export function createTools(workspace: string, options: ToolOptions = {}): Tool[] {
  const checkpointDir = options.checkpointDir ?? join(workspace, '.tuforge-checkpoints')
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
      description: '列出工作区文件（递归，自动跳过 node_modules/.git 等，并尊重根目录与子目录的 .gitignore）。先用它了解项目结构。',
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
      name: 'glob',
      description: '按文件名模式找文件，如 src/**/*.tsx、**/*.test.mjs、*.md。只返回匹配的路径（最近改动的排前面，.gitignore 忽略的文件不返回），比 list_files 全量列出省上下文；找某类文件时优先用它。',
      parameters: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: 'glob 模式：** 跨目录、* 不跨目录、{a,b} 二选一；没有 / 时按文件名匹配任意深度' },
          dir: { type: 'string', description: '只在这个子目录里找，默认整个工作区' }
        },
        required: ['pattern']
      },
      requiresApproval: false,
      execute: async (args) => {
        const pattern = String(args.pattern ?? '').trim()
        if (!pattern) throw new Error('pattern 不能为空，如 src/**/*.ts')
        const re = globToRegExp(pattern)
        const dir = resolveInWorkspace(workspace, String(args.dir ?? '.'))
        const files: string[] = []
        await walk(dir, resolve(workspace), files, 5000)
        const matched = files.filter((f) => re.test(f.replace(/\\/g, '/')))
        if (!matched.length) return `(没有匹配 ${pattern} 的文件)`
        // 最近改动的排前面：模型找「刚改过的文件」时不用再逐个 stat
        const withTime = await Promise.all(matched.map(async (f) => {
          try { return { f, mtime: (await stat(join(workspace, f))).mtimeMs } } catch { return { f, mtime: 0 } }
        }))
        withTime.sort((a, b) => b.mtime - a.mtime)
        const shown = withTime.slice(0, 200).map((x) => x.f)
        return truncate(shown.join('\n') + (withTime.length > shown.length ? `\n…[共 ${withTime.length} 个匹配，只显示最近改动的 ${shown.length} 个，请缩小模式]` : ''))
      }
    },
    {
      name: 'read_file',
      description: '读取文件内容（带行号）。改文件前先读。默认一次最多返回 2000 行，' +
        '大文件用 offset（起始行，从 1 数）+ limit（读几行）分页读，返回末尾会提示共多少行、下一页从哪行接着读；' +
        '也兼容旧写法 start_line/end_line。已知要看哪一段时只读那一段，省上下文。' +
        '.ipynb 会按单元格渲染（编号+类型+源码+文本输出，图片输出只报类型不塞 base64），' +
        '这时 offset/limit 数的是单元格；改 Notebook 用 notebook_edit 按编号改，不要改原始 JSON。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          offset: { type: 'number', description: '从第几行开始读（从 1 数），默认 1' },
          limit: { type: 'number', description: '最多读几行，默认 2000' },
          start_line: { type: 'number', description: '旧写法，等同 offset' },
          end_line: { type: 'number', description: '旧写法，读到第几行为止（含）' }
        },
        required: ['path']
      },
      requiresApproval: false,
      execute: async (args) => {
        const abs = resolveInWorkspace(workspace, String(args.path))
        if (isSensitiveRelPath(relative(resolve(workspace), abs))) {
          throw new Error('这是凭据类文件（.env / .ssh / .aws 等），不读进上下文；确需查看请让用户自己打开，模板文件 .env.example 可以读')
        }
        const info = await stat(abs)
        if (info.isDirectory()) throw new Error('这是目录不是文件，用 list_files 或 glob 看里面有什么')
        if (!info.isFile()) throw new Error('这不是普通文件，read_file 读不了')
        if (info.size === 0) return '(空文件，共 0 行)'
        if (isNotebookPath(String(args.path))) {
          // Notebook 按单元格渲染：原始 JSON 里输出图片是整段 base64，直接读会撑爆上下文
          if (info.size > 50 * 1024 * 1024) {
            throw new Error('这个 Notebook 超过 50MB（多半是输出里存了大量图片），先让用户在 Jupyter 里清掉输出再读')
          }
          const nb = parseNotebook(await readFile(abs, 'utf8'), String(args.path))
          const start = positiveLineArg(args.offset, 'offset') ?? positiveLineArg(args.start_line, 'start_line') ?? 1
          const limit = positiveLineArg(args.limit, 'limit')
          const endLine = positiveLineArg(args.end_line, 'end_line')
          if (endLine !== undefined && endLine < start) {
            throw new Error(`end_line（${endLine}）比起始单元格（${start}）还小，没有可读的单元格`)
          }
          return truncate(renderNotebook(nb, start, limit ?? (endLine !== undefined ? endLine - start + 1 : undefined)))
        }
        // 二进制先拦：图片/dll 当文本读进来只会污染上下文
        const handle = await open(abs, 'r')
        try {
          const head = Buffer.alloc(Math.min(8192, info.size))
          await handle.read(head, 0, head.length, 0)
          if (head.includes(0)) throw new Error('这是二进制文件，read_file 只读文本；图片请让用户以附件形式发，程序文件用 run_command 看类型')
        } finally {
          await handle.close()
        }
        const start = positiveLineArg(args.offset, 'offset') ?? positiveLineArg(args.start_line, 'start_line') ?? 1
        const limit = positiveLineArg(args.limit, 'limit')
        const endLine = positiveLineArg(args.end_line, 'end_line')
        if (endLine !== undefined && endLine < start) {
          throw new Error(`end_line（${endLine}）比起始行（${start}）还小，没有可读的行`)
        }
        const end = limit !== undefined ? start + limit - 1 : (endLine ?? start + READ_DEFAULT_LINES - 1)
        // 流式逐行读：大日志/大生成文件只把要的那段留在内存里，以前 >1MB 直接拒绝、
        // 提示「指定行范围分段读」却在看行范围之前就抛错，分段读根本走不通
        const picked: string[] = []
        let pickedChars = 0
        let total = 0
        let charCapped = false
        const rl = createInterface({ input: createReadStream(abs, { encoding: 'utf8' }), crlfDelay: Infinity })
        for await (const line of rl) {
          total++
          if (total < start || total > end || charCapped) continue
          const shown = line.length > MAX_OUTPUT ? line.slice(0, MAX_OUTPUT) + '…[本行过长，已截断]' : line
          const entry = `${total}\t${shown}`
          if (picked.length && pickedChars + entry.length > MAX_OUTPUT) { charCapped = true; continue }
          picked.push(entry)
          pickedChars += entry.length + 1
        }
        if (start > total) return `(文件共 ${total} 行，起始行 ${start} 超出末尾，没有内容；把 offset 改到 ${total} 以内)`
        const lastShown = start + picked.length - 1
        let notice = ''
        if (charCapped) {
          notice = `\n…[内容太长，只显示第 ${start}–${lastShown} 行（文件共 ${total} 行）；接着读用 offset=${lastShown + 1}，或用 grep 找具体内容]`
        } else if (lastShown < total) {
          notice = `\n…[只显示第 ${start}–${lastShown} 行，文件共 ${total} 行；接着读用 offset=${lastShown + 1}]`
        }
        return picked.join('\n') + notice
      }
    },
    {
      name: 'grep',
      description: '在工作区搜索代码（正则），默认返回 文件:行号:内容。找定义、找引用用它。' +
        'output_mode=files_with_matches 只列有命中的文件路径、=count 只报每个文件命中几行，' +
        '先摸清范围时用这两种，比把命中行全塞进上下文省得多（借鉴 Claude Code Grep）。' +
        'context_lines>0 时连同命中行上下几行一起返回（上下文行用 文件-行号- 标记），' +
        '看清一处命中不用再整文件 read_file。只想要一侧时用 before_context（只带上文）/' +
        'after_context（只带下文，如看函数签名下面的函数体），借鉴 Claude Code Grep 的 -B/-A；' +
        '两侧都给了 context_lines 时，before/after 只覆盖自己那一侧。ignore_case=true 时不分大小写。' +
        'multiline=true 时允许 pattern 跨行匹配（用 \\n 或 [\\s\\S] 跨行，如跨行的函数签名、链式调用），' +
        '默认逐行搜、跨行内容搜不到。' +
        '结果超过 head_limit（默认 100）会截断并在末尾报总数，别把截断后的结果当全部；' +
        '接着看下一页用 offset 跳过已看的条数（content 按命中行数、另两种按文件数，借鉴 Claude Code Grep），' +
        '不用调大 head_limit 把上下文撑爆。' +
        '已知范围时用 path 只搜某个子目录或单个文件（借鉴 Claude Code Grep 的 path），' +
        '大仓库里避免无关目录先把 2000 个文件的扫描上限吃掉、目标目录反而搜不到。' +
        '默认尊重 .gitignore（根目录与子目录的规则、! 放行都算），生成文件和日志不进结果；用 path 明确指定单个文件时照常搜那个文件。' +
        '只搜某种语言时用 type（如 ts 含 tsx/mts、py 含 pyi、rust、go、java、cpp、md、yaml，借鉴 Claude Code Grep 的 type），' +
        '不用自己拼容易漏后缀的 glob；type 可与 path、glob 叠加（同时满足才搜）。',
      parameters: {
        type: 'object',
        properties: {
          pattern: { type: 'string' },
          path: { type: 'string', description: '只在这个子目录或文件里搜（工作区相对路径），默认整个工作区' },
          glob: { type: 'string', description: '只搜匹配的文件，如 *.ts 或 src/**/*.tsx' },
          type: { type: 'string', description: '只搜这种文件类型，如 ts/py/rust/go/java/cpp/md/yaml（ts 含 tsx、py 含 pyi）；与 glob、path 叠加' },
          output_mode: {
            type: 'string',
            enum: ['content', 'files_with_matches', 'count'],
            description: 'content=命中行（默认）；files_with_matches=只列文件路径；count=每文件命中行数'
          },
          head_limit: { type: 'number', description: '最多返回几条（content 按命中行数、另两种按文件数），默认 100' },
          offset: { type: 'number', description: '跳过前几条再返回（content 按命中行数、另两种按文件数），默认 0；翻页时填上一页末尾提示的 offset' },
          context_lines: { type: 'number', description: '命中行上下各带几行上下文，默认 0，最多 10；只对 content 模式有效' },
          before_context: { type: 'number', description: '只带命中行上面几行（覆盖 context_lines 的上侧），默认跟随 context_lines，最多 10' },
          after_context: { type: 'number', description: '只带命中行下面几行（覆盖 context_lines 的下侧），默认跟随 context_lines，最多 10' },
          ignore_case: { type: 'boolean', description: 'true 则不分大小写匹配' },
          multiline: { type: 'boolean', description: 'true 则 pattern 可跨行匹配（\\n 或 [\\s\\S]），默认逐行' }
        },
        required: ['pattern']
      },
      requiresApproval: false,
      execute: async (args) => {
        let pattern: RegExp
        try {
          const flags = (args.ignore_case ? 'i' : '') + (args.multiline ? 'g' : '')
          pattern = new RegExp(String(args.pattern), flags)
        } catch (e) {
          throw new Error(`pattern 不是合法正则：${e instanceof Error ? e.message : String(e)}`)
        }
        const mode = String(args.output_mode ?? 'content')
        if (!['content', 'files_with_matches', 'count'].includes(mode)) {
          throw new Error(`output_mode 只能是 content / files_with_matches / count，收到的是 ${mode}`)
        }
        const headLimit = positiveLineArg(args.head_limit, 'head_limit') ?? 100
        // offset 从 0 数（跳过几条），写错直接报错让模型改，不要静默当 0 返回第一页
        let offset = 0
        if (args.offset !== undefined && args.offset !== null) {
          const n = Number(args.offset)
          if (!Number.isInteger(n) || n < 0) throw new Error(`offset 必须是非负整数（跳过前几条），收到的是 ${String(args.offset)}`)
          offset = n
        }
        const globRe = args.glob ? globToRegExp(String(args.glob)) : null
        // type 写错在扫文件之前就报错，别扫完一圈才发现类型名不对
        const typeMatch = args.type !== undefined && args.type !== null && String(args.type).trim() !== ''
          ? fileTypeMatcher(String(args.type))
          : null
        // 上下文分两侧（借鉴 Claude Code Grep 的 -B/-A）：context_lines 是两侧的默认值，
        // before_context/after_context 只覆盖自己那一侧——只看函数体时不用把上文也塞进上下文
        const contextBoth = contextLinesArg(args.context_lines, 'context_lines') ?? 0
        const contextBefore = contextLinesArg(args.before_context, 'before_context') ?? contextBoth
        const contextAfter = contextLinesArg(args.after_context, 'after_context') ?? contextBoth
        const files: string[] = []
        if (args.path !== undefined && args.path !== null && String(args.path).trim() !== '') {
          // path 限定范围（借鉴 Claude Code Grep）：目录只走该目录、文件只搜该文件；
          // 结果路径仍按工作区相对路径报，模型拿去 read_file 不用再拼前缀。
          // 路径不存在直接报错，不要静默返回「无匹配」让模型以为搜过了。
          const target = resolveInWorkspace(workspace, String(args.path))
          let info
          try {
            info = await stat(target)
          } catch {
            throw new Error(`path 不存在：${String(args.path)}，请先用 list_files 或 glob 确认路径`)
          }
          if (info.isDirectory()) await walk(target, resolve(workspace), files, 2000)
          else if (info.isFile()) files.push(relative(resolve(workspace), target))
          else throw new Error(`path 不是普通文件或目录：${String(args.path)}`)
        } else {
          await walk(resolve(workspace), resolve(workspace), files, 2000)
        }
        const out: string[] = []
        // 总数照常数完（walk 已封顶 2000 个文件），截断时能报准总数；
        // 以前满 100 处就停还不提示，模型会把前 100 处当成全部命中
        let totalMatches = 0
        let shownMatches = 0
        let hitFiles = 0
        for (const f of files) {
          if (isSensitiveRelPath(f)) continue // .env 等凭据文件不进搜索结果，理由同 read_file
          if (globRe && !globRe.test(f.replace(/\\/g, '/'))) continue
          if (typeMatch && !typeMatch(f)) continue
          try {
            // 先看是不是二进制：dll/pak/图片被当文本读进来，正则能命中一堆乱码，既污染上下文又白费时间
            const buf = await readFile(join(workspace, f))
            if (buf.includes(0)) continue
            const text = buf.toString('utf8')
            const lines = text.split('\n')
            const matched = args.multiline
              ? multilineMatchedLines(text, pattern)
              : new Set<number>()
            if (!args.multiline) lines.forEach((l, i) => { if (pattern.test(l)) matched.add(i) })
            if (!matched.size) continue
            const seenBefore = totalMatches // 本文件之前已数到的命中数，offset 窗口靠它定位
            totalMatches += matched.size
            hitFiles++
            if (mode === 'files_with_matches') {
              if (hitFiles > offset && hitFiles <= offset + headLimit) out.push(f)
              continue
            }
            if (mode === 'count') {
              if (hitFiles > offset && hitFiles <= offset + headLimit) out.push(`${f}: ${matched.size}`)
              continue
            }
            // 要展示的行 = 命中行 ± context；相邻命中上下文重叠时去重，断开处用 -- 分隔（ripgrep 风格）
            // offset 跳过的命中不展示、也不带上下文，窗口落在哪个文件就从那个文件中间接着显示
            const shown = new Set<number>()
            const displayed = new Set<number>() // 本页真正展示的命中；被 offset 跳过/截断的命中作上下文出现时不能标成命中行
            const sortedMatched = [...matched].sort((a, b) => a - b)
            const startIdx = Math.max(0, offset - seenBefore)
            for (const i of sortedMatched.slice(startIdx, startIdx + Math.max(0, headLimit - shownMatches))) {
              shownMatches++
              displayed.add(i)
              for (let j = Math.max(0, i - contextBefore); j <= Math.min(lines.length - 1, i + contextAfter); j++) shown.add(j)
            }
            let prev = -2
            for (const i of [...shown].sort((a, b) => a - b)) {
              if (contextBefore + contextAfter > 0 && prev >= 0 && i > prev + 1) out.push('--')
              out.push(displayed.has(i) ? `${f}:${i + 1}: ${lines[i].trim()}` : `${f}-${i + 1}- ${lines[i].trim()}`)
              prev = i
            }
          } catch { /* 二进制或不可读，跳过 */ }
        }
        if (!totalMatches) return '(无匹配)'
        // offset 超出总数时明说，别返回空结果让模型以为没匹配
        if (mode !== 'content' && offset >= hitFiles) {
          return `(共 ${hitFiles} 个文件有匹配，offset=${offset} 已超出末尾，没有可显示的文件；把 offset 改到 ${hitFiles} 以内)`
        }
        if (mode === 'content' && offset >= totalMatches) {
          return `(共 ${totalMatches} 处匹配，offset=${offset} 已超出末尾，没有可显示的命中；把 offset 改到 ${totalMatches} 以内)`
        }
        if (mode === 'files_with_matches') {
          const shownFiles = Math.min(headLimit, hitFiles - offset)
          if (offset + shownFiles < hitFiles) {
            out.push(offset === 0
              ? `…[共 ${hitFiles} 个文件有匹配，只显示前 ${shownFiles} 个；接着看用 offset=${shownFiles}，或缩小 pattern、用 glob 限定范围]`
              : `…[共 ${hitFiles} 个文件有匹配，显示第 ${offset + 1}–${offset + shownFiles} 个；接着看用 offset=${offset + shownFiles}]`)
          } else if (offset > 0) {
            out.push(`[共 ${hitFiles} 个文件有匹配，显示第 ${offset + 1}–${offset + shownFiles} 个，已到末尾]`)
          }
        } else if (mode === 'count') {
          const shownFiles = Math.min(headLimit, hitFiles - offset)
          if (offset + shownFiles < hitFiles) {
            out.push(offset === 0
              ? `…[共 ${totalMatches} 处匹配，分布在 ${hitFiles} 个文件，只显示前 ${shownFiles} 个文件；接着看用 offset=${shownFiles}，或缩小 pattern、用 glob 限定范围]`
              : `…[共 ${totalMatches} 处匹配，分布在 ${hitFiles} 个文件，显示第 ${offset + 1}–${offset + shownFiles} 个文件；接着看用 offset=${offset + shownFiles}]`)
          } else {
            out.push(offset === 0
              ? `[共 ${totalMatches} 处匹配，分布在 ${hitFiles} 个文件]`
              : `[共 ${totalMatches} 处匹配，分布在 ${hitFiles} 个文件，显示第 ${offset + 1}–${offset + shownFiles} 个文件，已到末尾]`)
          }
        } else if (offset + shownMatches < totalMatches) {
          out.push(offset === 0
            ? `…[共 ${totalMatches} 处匹配，只显示前 ${shownMatches} 处；接着看用 offset=${shownMatches}，或缩小 pattern、用 glob 限定范围]`
            : `…[共 ${totalMatches} 处匹配，显示第 ${offset + 1}–${offset + shownMatches} 处；接着看用 offset=${offset + shownMatches}]`)
        } else if (offset > 0) {
          out.push(`[共 ${totalMatches} 处匹配，显示第 ${offset + 1}–${offset + shownMatches} 处，已到末尾]`)
        }
        return truncate(out.join('\n'))
      }
    },
    {
      name: 'edit_file',
      description: '精确替换文件中的一段文本。old_text 默认必须在文件中唯一出现；' +
        '批量改名、统一换写法这类要替换所有出现处时设 replace_all=true，一次改完不用逐处凑上下文。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' },
          replace_all: { type: 'boolean', description: 'true 则替换 old_text 的全部出现处，默认只替换唯一一处' }
        },
        required: ['path', 'old_text', 'new_text']
      },
      requiresApproval: true,
      execute: async (args) => {
        const abs = resolveInWorkspace(workspace, String(args.path))
        if (isNotebookPath(String(args.path))) {
          throw new Error('这是 Notebook（.ipynb），不要改原始 JSON（容易改坏结构、还会碰到输出里的 base64），用 notebook_edit 按单元格编号改')
        }
        const content = await readFile(abs, 'utf8')
        const { content: next, count } = applyEditWithCount(
          content, String(args.old_text), String(args.new_text), args.replace_all === true
        )
        await checkpoint(checkpointDir, workspace, abs)
        await writeFile(abs, next, 'utf8')
        return args.replace_all === true ? `已编辑 ${args.path}（共替换 ${count} 处）` : `已编辑 ${args.path}`
      }
    },
    {
      name: 'multi_edit',
      description: '同一个文件要改多处时一次改完：edits 按顺序逐处精确替换（规则同 edit_file，' +
        '每处可单独设 replace_all），全部对得上才写文件，任一处失败则整体不改、不会留下改一半的半成品。' +
        '后面的 old_text 按前面改完后的内容匹配。只改一处用 edit_file，不同文件分别调用。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          edits: {
            type: 'array',
            description: '要做的修改，最多 20 处',
            items: {
              type: 'object',
              properties: {
                old_text: { type: 'string' },
                new_text: { type: 'string' },
                replace_all: { type: 'boolean', description: 'true 则这一处替换全部出现处' }
              },
              required: ['old_text', 'new_text']
            }
          }
        },
        required: ['path', 'edits']
      },
      requiresApproval: true,
      execute: async (args) => {
        const abs = resolveInWorkspace(workspace, String(args.path))
        if (isNotebookPath(String(args.path))) {
          throw new Error('这是 Notebook（.ipynb），不要改原始 JSON（容易改坏结构、还会碰到输出里的 base64），用 notebook_edit 按单元格编号改')
        }
        const content = await readFile(abs, 'utf8')
        const { content: next, places } = applyMultiEdit(content, args.edits)
        await checkpoint(checkpointDir, workspace, abs)
        await writeFile(abs, next, 'utf8')
        const steps = (args.edits as unknown[]).length
        return `已编辑 ${args.path}（${steps} 处修改，共替换 ${places} 处文本）`
      }
    },
    {
      name: 'notebook_edit',
      description: '改 Jupyter Notebook（.ipynb）的单元格（借鉴 Claude Code NotebookEdit）。' +
        '先用 read_file 看单元格编号：replace 替换第 cell_number 个单元格的全部内容（代码单元格的旧输出会清空），' +
        'insert 在第 cell_number 个之后插入新单元格（0=插到最前面），delete 删除第 cell_number 个。' +
        'new_source 是单元格的完整新内容。不要用 edit_file 改 .ipynb 的原始 JSON。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          edit_mode: { type: 'string', enum: ['replace', 'insert', 'delete'], description: '默认 replace' },
          cell_number: { type: 'number', description: 'read_file 显示的单元格编号（从 1 数）；insert 时表示插在第几个之后，0=最前面' },
          new_source: { type: 'string', description: '单元格的完整新内容（replace/insert 必填）' },
          cell_type: { type: 'string', enum: ['code', 'markdown'], description: 'insert 默认 code；replace 不填则保持原类型' }
        },
        required: ['path', 'cell_number']
      },
      requiresApproval: true,
      execute: async (args) => {
        const abs = resolveInWorkspace(workspace, String(args.path))
        if (!isNotebookPath(String(args.path))) {
          throw new Error('notebook_edit 只改 .ipynb 文件；普通文件用 edit_file / multi_edit')
        }
        const nb = parseNotebook(await readFile(abs, 'utf8'), String(args.path))
        const result = applyNotebookEdit(nb, args)
        await checkpoint(checkpointDir, workspace, abs)
        await writeFile(abs, serializeNotebook(nb), 'utf8')
        return `${result}（${args.path}）`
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
        const content = String(args.content)
        await checkpoint(checkpointDir, workspace, abs)
        await mkdir(dirname(abs), { recursive: true })
        await writeFile(abs, content, 'utf8')
        let packageType: string | undefined
        try {
          packageType = (JSON.parse(await readFile(join(workspace, 'package.json'), 'utf8')) as { type?: string }).type
        } catch { /* 没有 package.json */ }
        return `已写入 ${args.path}（${content.length} 字符）${moduleStyleHint(String(args.path), content, packageType)}`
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
      description: '查看未提交的改动 diff。汇报改了什么、检查改动用它。' +
        '默认看未暂存的改动；已经 git add 过的改动默认看不到，要设 staged=true 才看已暂存的（提交前复核用这个）。' +
        '改动很多时先设 stat=true 只看每个文件改了多少行（省上下文），再用 path 只看某个文件的完整 diff。' +
        '没被 git 跟踪的新文件不在 diff 里，空结果不代表没改动，先用 git_status 确认。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '只看某文件或子目录（工作区相对路径）' },
          staged: { type: 'boolean', description: 'true 则看已暂存（git add 过）的改动，默认看未暂存的' },
          stat: { type: 'boolean', description: 'true 则只报每个文件增删多少行，不给完整 diff' }
        }
      },
      requiresApproval: false,
      execute: async (args) => {
        const staged = args.staged === true
        const gitArgs = ['diff']
        if (staged) gitArgs.push('--cached')
        if (args.stat === true) gitArgs.push('--stat')
        if (args.path !== undefined && args.path !== null && String(args.path).trim() !== '') {
          // path 先过沙箱再转成工作区相对路径：以前原样传给 git，../ 能看到工作区外的 diff
          const rel = relative(resolve(workspace), resolveInWorkspace(workspace, String(args.path)))
          if (rel) gitArgs.push('--', rel)
        }
        const out = await git(workspace, gitArgs)
        // git() 把空输出换成「(无改动)」；这里换成能指导下一步的说法
        if (out.trim() === '(无改动)') {
          return staged
            ? '(没有已暂存的改动；未暂存的改动用 staged=false 看，没被 git 跟踪的新文件用 git_status 看)'
            : '(没有未暂存的改动；已 git add 的改动用 staged=true 看，没被 git 跟踪的新文件用 git_status 看)'
        }
        return truncate(out)
      }
    },
    {
      name: 'git_log',
      description: '查看最近的提交历史（短哈希、日期、标题，一行一条）。' +
        '了解项目最近改了什么、某个文件是谁在什么时候改的用它，不用走 run_command 的审批。' +
        'limit 控制条数（默认 20、最多 100），path 只看某个文件或子目录的提交。' +
        '只给标题不给完整 diff，要看某次提交改了什么用 git_show 传这里的哈希。',
      parameters: {
        type: 'object',
        properties: {
          limit: { type: 'number', description: '最多返回几条提交，默认 20，最多 100' },
          path: { type: 'string', description: '只看这个文件或子目录的提交（工作区相对路径）' }
        }
      },
      requiresApproval: false,
      execute: async (args) => {
        // limit 写错直接报错让模型改，不要静默当默认条数返回、让模型以为看全了
        let limit = 20
        if (args.limit !== undefined && args.limit !== null) {
          const n = Number(args.limit)
          if (!Number.isInteger(n) || n < 1) throw new Error(`limit 必须是正整数（最多返回几条提交），收到的是 ${String(args.limit)}`)
          limit = Math.min(100, n)
        }
        const gitArgs = ['log', `-n${limit}`, '--date=short', '--format=%h %ad %s']
        if (args.path !== undefined && args.path !== null && String(args.path).trim() !== '') {
          // path 先过沙箱再转成工作区相对路径，理由同 git_diff：不能看到工作区外的历史
          const rel = relative(resolve(workspace), resolveInWorkspace(workspace, String(args.path)))
          if (rel) gitArgs.push('--', rel)
        }
        let out: string
        try {
          out = await git(workspace, gitArgs)
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e)
          if (/not a git repository/i.test(msg)) {
            throw new Error('当前工作区不是 git 仓库，没有提交历史可看；先用 list_files 了解项目结构')
          }
          if (/does not have any commits|ambiguous argument|unknown revision/i.test(msg)) {
            return '(这个仓库还没有任何提交；当前改动用 git_status / git_diff 看)'
          }
          throw e
        }
        if (out.trim() === '(无改动)') {
          return `(没有符合条件的提交${gitArgs.includes('--') ? '：这个路径还没有被提交过，可能是新文件，用 git_status 确认' : ''})`
        }
        return truncate(out)
      }
    },
    {
      name: 'git_show',
      description: '查看某一次提交改了什么（提交说明 + 完整 diff，只读不用审批）。' +
        '先用 git_log 拿到哈希，再用它看那次提交的细节，不要走 run_command 跑 git show。' +
        'ref 默认 HEAD，也可填哈希、HEAD~1、分支/标签名；改动很多时先设 stat=true 只看每个文件改了多少行，' +
        '再用 path 只看某个文件在那次提交里的 diff。凭据类文件（.env/.ssh 等）不显示。',
      parameters: {
        type: 'object',
        properties: {
          ref: { type: 'string', description: '提交哈希、HEAD、HEAD~1 或分支/标签名，默认 HEAD' },
          path: { type: 'string', description: '只看这个文件或子目录在该提交里的改动（工作区相对路径）' },
          stat: { type: 'boolean', description: 'true 则只报每个文件增删多少行，不给完整 diff' }
        }
      },
      requiresApproval: false,
      execute: async (args) => {
        const ref = gitShowRef(args.ref)
        // --no-ext-diff/--no-textconv：只读工具不能顺带执行仓库配置里的外部 diff/文本转换命令
        const gitArgs = ['show', '--no-ext-diff', '--no-textconv']
        if (args.stat === true) gitArgs.push('--stat')
        gitArgs.push(ref, '--')
        let rel = ''
        if (args.path !== undefined && args.path !== null && String(args.path).trim() !== '') {
          // path 先过沙箱再转相对路径（同 git_diff/git_log）；凭据文件点名也不给看
          rel = relative(resolve(workspace), resolveInWorkspace(workspace, String(args.path)))
          if (rel && isSensitiveRelPath(rel)) {
            throw new Error('这是凭据类文件（.env / .ssh / .aws 等），不读进上下文；模板文件 .env.example 可以看')
          }
          gitArgs.push(rel || '.')
        } else {
          gitArgs.push('.')
        }
        // 整次提交/目录视图排除凭据文件；点名看 .env.example 这类模板时别把目标也排掉
        const base = rel.replace(/\\/g, '/').split('/').pop()?.toLowerCase() ?? ''
        if (!/^\.env\.(example|sample|template)$/.test(base)) gitArgs.push(...GIT_SHOW_EXCLUDES)
        let out: string
        try {
          out = await git(workspace, gitArgs)
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e)
          if (/not a git repository/i.test(msg)) {
            throw new Error('当前工作区不是 git 仓库，没有提交可看；先用 list_files 了解项目结构')
          }
          if (/unknown revision|ambiguous argument|bad revision|invalid object name/i.test(msg)) {
            throw new Error(`找不到这个提交：${ref}。先用 git_log 看最近提交的哈希，或确认分支/标签名没写错；仓库还没有提交时 HEAD 也不存在`)
          }
          throw e
        }
        // 指定了 path 却没 diff：明说这个路径在该提交里没改动，别让模型对着提交说明猜
        const hasDiff = out.includes('diff --git') || (args.stat === true && /\|/.test(out))
        if (rel && !hasDiff) {
          return `${truncate(out)}\n(这个提交里 ${String(args.path)} 没有改动；想看它最近哪次被改过用 git_log 的 path 参数)`
        }
        return truncate(out)
      }
    },
    {
      name: 'run_command',
      description:
        '在工作区执行命令（如跑测试、构建）。有超时、输出截断和危险命令拦截' +
        '（rm -rf /、curl|sh、git 强推、读 .env/.ssh 等即使自动批准也直接拒绝）。' +
        '在子包/子目录里跑命令（如 monorepo 的 packages/xxx）用 workdir 指定工作目录，不要拼 cd 子目录 && ...，' +
        '拼 cd 时相对路径和报错里的位置都容易对不上。' +
        '开发服务器、watch 这类不会自己退出的命令必须设 background=true，在后台启动后用 read_output 读输出。',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string' },
          workdir: { type: 'string', description: '在哪个目录里执行（工作区相对路径，默认工作区根目录），如 packages/cost-mcp' },
          timeout_ms: { type: 'number' },
          background: { type: 'boolean', description: 'true 则后台启动并立即返回任务号' }
        },
        required: ['command']
      },
      requiresApproval: true,
      execute: async (args, signal) => {
        const command = String(args.command)
        // 前台和后台都拦：后台启动同样是真执行，不能绕过这一层
        const danger = checkDangerousCommand(command)
        if (danger) {
          throw new Error(`危险命令已拦截：${danger}。请改用更安全的写法；确需执行请让用户在终端手动运行。`)
        }
        // workdir 先过沙箱再验存在：写错目录时明确报错让模型改，
        // 不要让 shell 在不存在的目录里启动失败、报一句看不懂的 spawn 错误
        const workdirArg = args.workdir === undefined || args.workdir === null ? '' : String(args.workdir).trim()
        const cwd = workdirArg ? resolveInWorkspace(workspace, workdirArg) : resolve(workspace)
        if (workdirArg) {
          const info = await stat(cwd).catch(() => null)
          if (!info) throw new Error(`workdir 不存在：${workdirArg}。先用 list_files/glob 确认子目录名，或去掉 workdir 在工作区根目录执行。`)
          if (!info.isDirectory()) throw new Error(`workdir 不是目录：${workdirArg}。workdir 要填目录（如 packages/cost-mcp），不是文件。`)
        }
        if (args.background) {
          if (!options.background) throw new Error('当前环境不支持后台任务，请去掉 background 参数')
          const task = options.background.start(command, cwd)
          return `已在后台启动（任务 ${task.id}）${workdirArg ? `，工作目录 ${workdirArg}` : ''}：${command}\n用 read_output 读取输出，用 stop_task 结束它。`
        }
        const timeout = Math.min(Number(args.timeout_ms ?? 60_000), 300_000)
        return new Promise((resolvePromise, reject) => {
          let timedOut = false
          // 必须用 spawnShell 而不是 exec：exec 起的 shell 不是进程组组长，
          // POSIX 下 killTree 的 process.kill(-pid) 会失败、只能杀掉 shell 本身，
          // 它启动的 node 等子进程变孤儿还占着输出管道，回调要等子进程自己跑完才触发。
          // spawnShell 在 POSIX 下 detached 成独立进程组，整组能一起结束。
          const child = spawnShell(command, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
          const MAX_BUFFER = 10 * 1024 * 1024
          let stdout = ''
          let stderr = ''
          child.stdout.on('data', (chunk: Buffer) => { if (stdout.length < MAX_BUFFER) stdout += chunk.toString('utf8') })
          child.stderr.on('data', (chunk: Buffer) => { if (stderr.length < MAX_BUFFER) stderr += chunk.toString('utf8') })
          // 超时和停止都连同子进程树一起结束：只杀 shell 的话，它启动的 node 等进程会变成孤儿继续占着端口
          const onKill = (): void => killTree(child.pid)
          const timer = setTimeout(() => {
            timedOut = true
            onKill()
          }, timeout)
          const onAbort = (): void => onKill()
          signal?.addEventListener('abort', onAbort, { once: true })
          if (signal?.aborted) onKill()
          child.on('error', (err) => {
            clearTimeout(timer)
            signal?.removeEventListener('abort', onAbort)
            reject(new Error(`命令启动失败：${err.message}`))
          })
          child.on('close', (code) => {
            clearTimeout(timer)
            signal?.removeEventListener('abort', onAbort)
            const out = truncate([stdout, stderr].filter(Boolean).join('\n'))
            if (signal?.aborted) reject(new Error(`命令已被用户停止。输出:\n${out || '(没有输出)'}`))
            else if (timedOut) reject(new Error(`命令超时被终止（上限 ${Math.round(timeout / 1000)} 秒）。输出:\n${out || '(没有输出)'}`))
            else if (code === 0) resolvePromise(out || '(无输出，执行成功)')
            else reject(new Error(`退出码非零（${code ?? '未知'}）。${out ? `输出:\n${out}` : '命令没有任何输出。'}`))
          })
        })
      }
    },
    {
      name: 'read_output',
      description: '读取后台任务自上次读取以来的新输出（如开发服务器的日志）。',
      parameters: {
        type: 'object',
        properties: { task_id: { type: 'number' }, wait_ms: { type: 'number', description: '没有新输出时最多等多久，默认 2000' } },
        required: ['task_id']
      },
      requiresApproval: false,
      execute: async (args) => {
        if (!options.background) throw new Error('当前环境不支持后台任务')
        const out = await options.background.read(Number(args.task_id), Number(args.wait_ms ?? 2000))
        if (!out) throw new Error('后台任务不存在')
        const body = out.output || '(暂无新输出)'
        return out.running ? `${body}\n[任务仍在运行]` : `${body}\n[任务已结束，退出码 ${out.exitCode}]`
      }
    },
    {
      name: 'stop_task',
      description: '结束后台任务（如开发服务器）。',
      parameters: { type: 'object', properties: { task_id: { type: 'number' } }, required: ['task_id'] },
      requiresApproval: false,
      execute: async (args) => {
        if (!options.background) throw new Error('当前环境不支持后台任务')
        return (await options.background.stop(Number(args.task_id))) ? `已结束后台任务 ${args.task_id}` : '后台任务不存在或已结束'
      }
    },
    {
      name: 'fetch_url',
      description: '抓取一个公开网页并转成纯文本（官方文档、报错说明、Release 页面等）。只接受公网 http/https 地址，本机/内网地址会被拒绝；需要 JS 渲染的页面可能抓不到正文。查资料时优先用它，不要用 run_command curl。',
      parameters: { type: 'object', properties: { url: { type: 'string', description: '要抓取的完整地址，如 https://example.com/docs' } }, required: ['url'] },
      // 地址是模型拼的，可能把工作区内容编码进查询串带出去，所以走审批让用户看一眼
      requiresApproval: true,
      execute: async (args, signal) => fetchUrl(String(args.url ?? ''), options.fetchUrl, signal)
    },
    {
      name: 'open_preview',
      description: '在应用的内置浏览器面板里打开地址，用来预览本地开发服务器。只接受 localhost / 127.0.0.1 地址。',
      parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
      requiresApproval: false,
      execute: async (args) => {
        if (!options.openPreview) return '当前环境没有内置浏览器面板'
        const url = String(args.url)
        if (!isLocalUrl(url)) throw new Error('只能预览本机地址（localhost / 127.0.0.1）')
        options.openPreview(url)
        return `已在内置浏览器打开 ${url}`
      }
    }
  ]
}
