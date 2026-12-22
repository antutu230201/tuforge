// Jupyter Notebook（.ipynb）读写，借鉴 Claude Code 的 NotebookRead / NotebookEdit。
// .ipynb 本质是 JSON：直接 read_file 会把单元格输出里的图片 base64 整段塞进上下文，
// edit_file 改原始 JSON 又容易改坏结构。所以读的时候按单元格渲染（输出只留文本摘要），
// 改的时候按单元格编号操作，其余字段（metadata、id、kernelspec）原样保留。

import { randomUUID } from 'node:crypto'

type Json = Record<string, unknown>

export interface Notebook {
  cells: Json[]
  nbformat?: number
  nbformat_minor?: number
  [key: string]: unknown
}

export function isNotebookPath(path: string): boolean {
  return /\.ipynb$/i.test(path)
}

export function parseNotebook(text: string, path: string): Notebook {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error(`${path} 不是合法的 Notebook（JSON 解析失败），不要用 write_file 整体覆盖，先让用户确认文件是否损坏`)
  }
  const nb = parsed as Partial<Notebook> | null
  if (!nb || typeof nb !== 'object' || !Array.isArray(nb.cells)) {
    throw new Error(`${path} 不是 Notebook 格式（缺少 cells 数组），不要用 write_file 整体覆盖`)
  }
  return nb as Notebook
}

/** source / text 字段可能是字符串，也可能是逐行字符串数组，统一成一段文本 */
function asText(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.filter((x) => typeof x === 'string').join('')
  return ''
}

/** 源码写回时按 Jupyter 的惯例拆成逐行数组（每行带 \n，最后一行不带） */
function toSourceLines(source: string): string[] {
  if (!source) return []
  const lines = source.replace(/\r\n/g, '\n').split('\n')
  return lines.map((line, i) => (i < lines.length - 1 ? line + '\n' : line)).filter((line, i, arr) => line !== '' || i < arr.length - 1)
}

const MAX_OUTPUT_CHARS = 2_000

function capOutput(text: string): string {
  const trimmed = text.replace(/\n+$/, '')
  return trimmed.length > MAX_OUTPUT_CHARS
    ? trimmed.slice(0, MAX_OUTPUT_CHARS) + `\n…[输出过长，已截断，共 ${trimmed.length} 字符]`
    : trimmed
}

/** 一个输出项转成给模型看的文本；图片/HTML 这类二进制或富文本只报类型，不进上下文 */
function renderOutput(output: Json): string {
  const type = String(output.output_type ?? '')
  if (type === 'stream') return capOutput(asText(output.text))
  if (type === 'error') {
    const traceback = Array.isArray(output.traceback)
      ? output.traceback.filter((x) => typeof x === 'string').join('\n').replace(/\x1b\[[0-9;]*m/g, '')
      : ''
    return capOutput(traceback || `${String(output.ename ?? 'Error')}: ${String(output.evalue ?? '')}`)
  }
  if (type === 'execute_result' || type === 'display_data') {
    const data = (output.data ?? {}) as Json
    if (typeof data['text/plain'] === 'string' || Array.isArray(data['text/plain'])) {
      return capOutput(asText(data['text/plain']))
    }
    const kinds = Object.keys(data)
    if (kinds.some((k) => k.startsWith('image/'))) return '[图片输出，未显示]'
    if (kinds.length) return `[${kinds.join('、')} 输出，未显示]`
  }
  return ''
}

/**
 * 按单元格渲染 Notebook。offset/limit 在这里数的是单元格（从 1 数），不是行；
 * 单元格编号就是 notebook_edit 的 cell_number，读完直接能对上号改。
 */
export function renderNotebook(nb: Notebook, offset = 1, limit?: number): string {
  const total = nb.cells.length
  if (total === 0) return '(空 Notebook，共 0 个单元格；用 notebook_edit 的 insert 模式加第一个，cell_number=0)'
  if (offset > total) return `(Notebook 共 ${total} 个单元格，起始单元格 ${offset} 超出末尾；把 offset 改到 ${total} 以内)`
  const end = limit !== undefined ? Math.min(total, offset + limit - 1) : total
  const parts: string[] = [`(Notebook，共 ${total} 个单元格${offset > 1 || end < total ? `，显示第 ${offset}–${end} 个` : ''}；改单元格用 notebook_edit，cell_number 就是下面的编号)`]
  for (let i = offset - 1; i < end; i++) {
    const cell = nb.cells[i] ?? {}
    const kind = String(cell.cell_type ?? 'code')
    const source = asText(cell.source).replace(/\n+$/, '')
    parts.push(`\n[单元格 ${i + 1} · ${kind}]\n${source || '(空)'}`)
    if (kind === 'code' && Array.isArray(cell.outputs)) {
      const rendered = cell.outputs
        .map((o) => renderOutput((o ?? {}) as Json))
        .filter(Boolean)
      if (rendered.length) parts.push(`[输出]\n${rendered.join('\n')}`)
    }
  }
  if (end < total) parts.push(`\n…[还有 ${total - end} 个单元格没显示，接着读用 offset=${end + 1}]`)
  return parts.join('\n')
}

export interface NotebookEditArgs {
  edit_mode?: unknown
  cell_number?: unknown
  new_source?: unknown
  cell_type?: unknown
}

/**
 * 按单元格编号改 Notebook，返回一句说明。先全部校验再动 cells，
 * 参数写错时 Notebook 一个字不动，报错里写清正确范围让模型自己改。
 * cell_number 从 1 数（和 read_file 显示的编号一致）；insert 时表示「插在第几个之后」，0 = 最前面。
 */
export function applyNotebookEdit(nb: Notebook, args: NotebookEditArgs): string {
  const mode = String(args.edit_mode ?? 'replace')
  if (!['replace', 'insert', 'delete'].includes(mode)) {
    throw new Error(`edit_mode 只能是 replace / insert / delete，收到的是 ${mode}`)
  }
  const cellNumber = Number(args.cell_number)
  if (!Number.isInteger(cellNumber)) {
    throw new Error(`cell_number 必须是整数（read_file 显示的单元格编号，从 1 数；insert 时 0 表示插到最前面），收到的是 ${String(args.cell_number)}`)
  }
  const total = nb.cells.length
  const cellType = args.cell_type === undefined ? undefined : String(args.cell_type)
  if (cellType !== undefined && !['code', 'markdown'].includes(cellType)) {
    throw new Error(`cell_type 只能是 code / markdown，收到的是 ${cellType}`)
  }

  if (mode === 'delete') {
    if (cellNumber < 1 || cellNumber > total) {
      throw new Error(`要删的单元格 ${cellNumber} 不存在，Notebook 共 ${total} 个单元格（编号 1–${total}）`)
    }
    nb.cells.splice(cellNumber - 1, 1)
    return `已删除第 ${cellNumber} 个单元格（还剩 ${nb.cells.length} 个）`
  }

  if (typeof args.new_source !== 'string') {
    throw new Error(`${mode} 模式必须给 new_source（单元格的完整新内容，不是 diff）`)
  }
  const source = toSourceLines(args.new_source)

  if (mode === 'insert') {
    if (cellNumber < 0 || cellNumber > total) {
      throw new Error(`insert 的 cell_number 表示插在第几个单元格之后，范围 0–${total}（0=最前面），收到的是 ${cellNumber}`)
    }
    const kind = cellType ?? 'code'
    const cell: Json = { cell_type: kind, metadata: {}, source }
    if (kind === 'code') {
      cell.execution_count = null
      cell.outputs = []
    }
    // nbformat 4.5+ 要求每个单元格有唯一 id，缺了 Jupyter 会报错修复
    if ((nb.nbformat ?? 4) > 4 || ((nb.nbformat ?? 4) === 4 && (nb.nbformat_minor ?? 0) >= 5)) {
      cell.id = randomUUID().replace(/-/g, '').slice(0, 8)
    }
    nb.cells.splice(cellNumber, 0, cell)
    return `已在第 ${cellNumber} 个单元格之后插入新的 ${kind} 单元格（现在共 ${nb.cells.length} 个，新单元格编号 ${cellNumber + 1}）`
  }

  // replace
  if (cellNumber < 1 || cellNumber > total) {
    throw new Error(`要改的单元格 ${cellNumber} 不存在，Notebook 共 ${total} 个单元格（编号 1–${total}）；新增单元格用 insert 模式`)
  }
  const cell = nb.cells[cellNumber - 1]
  const kind = cellType ?? String(cell.cell_type ?? 'code')
  cell.cell_type = kind
  cell.source = source
  if (kind === 'code') {
    // 源码改了，旧输出就是过期的，留着会误导后面的判断，清掉等重新运行
    cell.outputs = []
    cell.execution_count = null
  } else {
    delete cell.outputs
    delete cell.execution_count
  }
  return `已替换第 ${cellNumber} 个单元格（${kind}）${kind === 'code' ? '，旧输出已清空' : ''}`
}

/** 写回文件：缩进 1 格和 Jupyter 自己保存的格式一致，diff 不会整文件翻新 */
export function serializeNotebook(nb: Notebook): string {
  return JSON.stringify(nb, null, 1) + '\n'
}
