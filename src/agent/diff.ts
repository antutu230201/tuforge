// 统一 diff 解析：把 git diff 的文本拆成 文件 → 块 → 行，并能从多块补丁里精确取出单块重建补丁。
// "按块接受 / 放弃"就靠它。
import { createHash } from 'node:crypto'
import type { DiffHunk, DiffLine } from '../shared/types'

export type { DiffHunk, DiffLine }

/** 解析出的行：比界面多记一个"该行末尾没有换行符"标记，重建补丁要用 */
export interface RawDiffLine extends DiffLine {
  noNewline?: boolean
}

export interface RawHunk extends Omit<DiffHunk, 'lines'> {
  lines: RawDiffLine[]
}

export interface FilePatch {
  path: string
  status: 'A' | 'D' | 'M'
  /** 文件头（diff --git / index / --- / +++ 这几行），重建补丁时拼在块前面 */
  head: string
  /** 整个文件的原始补丁文本 */
  text: string
  binary: boolean
  hunks: RawHunk[]
  /** 未跟踪的新文件（补丁是合成的，不是 git diff 给的） */
  untracked?: boolean
  /** 文件太大，不解析内容，只能整文件操作 */
  tooLarge?: boolean
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/
const MARK: Record<DiffLine['type'], string> = { add: '+', del: '-', ctx: ' ' }

/** git 的 C 风格引号路径（"a/\346\265\213"）还原成原样 */
export function unquoteGitPath(raw: string): string {
  if (!raw.startsWith('"') || !raw.endsWith('"')) return raw
  const body = raw.slice(1, -1)
  const bytes: number[] = []
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    if (ch !== '\\') {
      bytes.push(...Buffer.from(ch, 'utf8'))
      continue
    }
    const octal = /^[0-7]{1,3}/.exec(body.slice(i + 1))?.[0]
    if (octal) {
      bytes.push(parseInt(octal, 8))
      i += octal.length
    } else if (body[i + 1] === 'n') {
      bytes.push(10)
      i++
    } else if (body[i + 1] === 't') {
      bytes.push(9)
      i++
    } else {
      bytes.push(body.charCodeAt(i + 1))
      i++
    }
  }
  return Buffer.from(bytes).toString('utf8')
}

function stripPrefix(raw: string): string | null {
  if (raw === '/dev/null') return null
  // 引号包着的路径要先反转义，再去 a/ b/ 前缀
  return unquoteGitPath(raw).replace(/^[ab]\//, '')
}

function headPath(head: string[]): string {
  const plus = head.find((l) => l.startsWith('+++ '))
  const minus = head.find((l) => l.startsWith('--- '))
  return (plus && stripPrefix(plus.slice(4))) ?? (minus && stripPrefix(minus.slice(4))) ?? ''
}

/** 把一块改动还原成可交给 git apply 的补丁文本 */
export function hunkPatch(file: FilePatch, hunk: RawHunk): string {
  return `${file.head}${hunkBody(hunk)}`
}

function hunkBody(hunk: RawHunk): string {
  const lines = hunk.lines
    .map((l) => MARK[l.type] + l.text + (l.noNewline ? '\n\\ No newline at end of file' : ''))
    .join('\n')
  return `${hunk.header}\n${lines}\n`
}

/**
 * 块的身份证：路径 + 块头 + 块内容。
 * 故意不含文件头里的 index 哈希行 —— 暂存了同一文件的另一块，index 哈希会变，但这一块本身没变，ID 不该失效。
 */
function withIds(file: FilePatch): FilePatch {
  for (const hunk of file.hunks) {
    hunk.id = createHash('sha1').update(`${file.path}\n${hunkBody(hunk)}`).digest('hex').slice(0, 12)
  }
  return file
}

function makeFile(head: string[]): FilePatch {
  const text = head.join('\n') + '\n'
  return {
    path: headPath(head),
    status: /^new file mode /m.test(text) ? 'A' : /^deleted file mode /m.test(text) ? 'D' : 'M',
    head: text,
    text,
    binary: /^Binary files .* differ$|^GIT binary patch/m.test(text),
    hunks: []
  }
}

export function parseUnifiedDiff(text: string): FilePatch[] {
  const files: FilePatch[] = []
  const lines = text.split('\n')
  if (lines[lines.length - 1] === '') lines.pop() // 结尾换行之后的空串

  let head: string[] = [] // 当前文件 diff --git 到第一个 @@ 之间的行
  let hunk: RawHunk | null = null
  let oldNo = 0
  let newNo = 0
  let started = false // 当前文件是否已经建好对象（二进制文件没有 @@ 行，靠下一个 diff --git 收尾）

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      if (head.length && !started) files.push(makeFile(head))
      head = [line]
      hunk = null
      started = false
      continue
    }
    if (!head.length) continue // diff 之前的无关输出

    const m = HUNK_RE.exec(line)
    if (m) {
      // 遇到第一个块头，文件头才算收集完
      if (!started) {
        files.push(makeFile(head))
        started = true
      }
      oldNo = Number(m[1])
      newNo = Number(m[3])
      hunk = {
        id: '',
        header: line,
        oldStart: Number(m[1]),
        oldLines: m[2] === undefined ? 1 : Number(m[2]),
        newStart: Number(m[3]),
        newLines: m[4] === undefined ? 1 : Number(m[4]),
        lines: []
      }
      files[files.length - 1].hunks.push(hunk)
      files[files.length - 1].text += line + '\n'
      continue
    }
    if (!started) {
      head.push(line)
      continue
    }

    const file = files[files.length - 1]
    file.text += line + '\n'
    if (!hunk) continue
    if (line.startsWith('\\')) {
      const last = hunk.lines[hunk.lines.length - 1]
      if (last) last.noNewline = true
      continue
    }
    const mark = line[0]
    const body = line.slice(1)
    if (mark === '+') hunk.lines.push({ type: 'add', oldNo: null, newNo: newNo++, text: body })
    else if (mark === '-') hunk.lines.push({ type: 'del', oldNo: oldNo++, newNo: null, text: body })
    else if (mark === ' ') hunk.lines.push({ type: 'ctx', oldNo: oldNo++, newNo: newNo++, text: body })
  }
  if (head.length && !started) files.push(makeFile(head))
  for (const file of files) withIds(file)
  return files
}

/**
 * 给未跟踪的新文件合成一份"全新增"补丁：不动 index，也能按块暂存。
 * 每块 chunkSize 行。crlfToLf 为 true 时去掉行尾 \r（仓库开了 autocrlf 时 git 存的就是 LF）。
 */
export function newFilePatch(path: string, content: string, options: { chunkSize?: number; crlfToLf?: boolean } = {}): FilePatch {
  const chunkSize = options.chunkSize ?? 12
  const head = `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n`
  const parts = content.split(/(?<=\n)/) // 每段自带换行符
  const trailingEol = parts[parts.length - 1] === ''
  const lines = parts.slice(0, trailingEol ? -1 : undefined).map((p) => p.replace(options.crlfToLf ? /\r?\n$/ : /\n$/, ''))
  const file: FilePatch = { path, status: 'A', head, text: head, binary: false, hunks: [] }
  for (let i = 0; i < lines.length; i += chunkSize) {
    const chunk = lines.slice(i, i + chunkSize)
    const hunk: RawHunk = {
      id: '',
      header: `@@ -0,0 +${i + 1},${chunk.length} @@`,
      oldStart: 0,
      oldLines: 0,
      newStart: i + 1,
      newLines: chunk.length,
      lines: chunk.map((text, j) => ({
        type: 'add' as const,
        oldNo: null,
        newNo: i + 1 + j,
        text,
        // 整个文件最后一段没有换行符时，该行要打标记
        ...(!trailingEol && i + j === lines.length - 1 ? { noNewline: true } : {})
      }))
    }
    file.hunks.push(hunk)
    file.text += hunkPatch(file, hunk)
  }
  return withIds(file)
}

/** 二进制文件：没有行级内容，只能整文件操作 */
export function binaryFile(path: string, status: 'A' | 'D' | 'M'): FilePatch {
  return { path, status, head: '', text: '', binary: true, hunks: [] }
}

/** 统计一个块里新增 / 删除的行数 */
export function countHunk(hunk: RawHunk): { additions: number; deletions: number } {
  let additions = 0
  let deletions = 0
  for (const l of hunk.lines) {
    if (l.type === 'add') additions++
    else if (l.type === 'del') deletions++
  }
  return { additions, deletions }
}
