// 文件树面板：看工作目录里的文件，点开预览，一键把路径引用到输入框（@路径）。
import { useEffect, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, AtSign, FileCode2, Folder, FolderOpen, RefreshCw } from 'lucide-react'
import type { ThreadData } from '../logic/threads'
import { api, errorMessage } from '../api'
import { useI18n } from '../i18n'
import { PanelShell } from './PanelShell'

type ToastLevel = 'info' | 'success' | 'error'

interface TreeNode {
  name: string
  /** 相对工作目录的路径；目录以 / 结尾 */
  path: string
  dir: boolean
  children: TreeNode[]
}

/** 主进程给的是扁平列表（"src/"、"src/a.ts"、"src/sub/"），这里拼成树 */
export function buildTree(files: string[]): TreeNode[] {
  const root: TreeNode[] = []
  const dirs = new Map<string, TreeNode>()
  const openDir = (path: string, name: string, bag: TreeNode[]): TreeNode => {
    let node = dirs.get(path)
    if (!node) {
      node = { name, path, dir: true, children: [] }
      dirs.set(path, node)
      bag.push(node)
    }
    return node
  }
  for (const file of files) {
    const parts = file.replace(/\\/g, '/').split('/').filter(Boolean)
    if (!parts.length) continue
    const isDir = file.endsWith('/')
    let bag = root
    for (let i = 0; i < parts.length - (isDir ? 0 : 1); i++) bag = openDir(`${parts.slice(0, i + 1).join('/')}/`, parts[i], bag).children
    if (isDir) openDir(file.replace(/\\/g, '/'), parts[parts.length - 1], bag)
    else bag.push({ name: parts[parts.length - 1], path: file.replace(/\\/g, '/'), dir: false, children: [] })
  }
  const sort = (nodes: TreeNode[]): TreeNode[] => {
    // 文件夹在前，各自按名字排
    nodes.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, 'zh-Hans-CN'))
    for (const node of nodes) sort(node.children)
    return nodes
  }
  return sort(root)
}

export function FileTreePanel({ thread, onInsert, onClose, onToast }: {
  thread: ThreadData
  /** 把文字插到当前输入框（"@路径 "） */
  onInsert: (text: string) => void
  onClose: () => void
  onToast: (message: string, level?: ToastLevel) => void
}): React.JSX.Element {
  const { t } = useI18n()
  const [files, setFiles] = useState<string[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [selected, setSelected] = useState<{ path: string; content: string } | null>(null)

  const load = async (): Promise<void> => {
    try {
      setFiles(await api().listFiles(thread.id))
      setError(null)
    } catch (err) {
      setFiles(null)
      setError(errorMessage(err))
    }
  }
  useEffect(() => { void load() }, [thread.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const tree = useMemo(() => (files ? buildTree(files) : []), [files])
  const total = files?.filter((file) => !file.endsWith('/')).length ?? 0

  const open = async (node: TreeNode): Promise<void> => {
    if (node.dir) {
      setCollapsed((prev) => {
        const next = new Set(prev)
        if (next.has(node.path)) next.delete(node.path)
        else next.add(node.path)
        return next
      })
      return
    }
    try {
      const content = await api().readFile(thread.id, node.path)
      setSelected({ path: node.path, content })
    } catch (err) {
      onToast(errorMessage(err), 'error')
    }
  }

  const render = (nodes: TreeNode[], depth: number): React.JSX.Element[] =>
    nodes.map((node) => {
      const openDir = node.dir && !collapsed.has(node.path)
      return (
        <div key={node.path}>
          <button
            type="button"
            className={`tree-row ${selected?.path === node.path ? 'tree-row-on' : ''}`}
            style={{ paddingLeft: 8 + depth * 14 }}
            title={node.path}
            data-testid="tree-row"
            data-path={node.path}
            onClick={() => { void open(node) }}
            onDoubleClick={() => { if (!node.dir) onInsert(`@${node.path} `) }}
          >
            {node.dir ? (openDir ? <ChevronDown size={12} className="tree-chevron" /> : <ChevronRight size={12} className="tree-chevron" />) : <span className="tree-chevron" />}
            {node.dir ? (openDir ? <FolderOpen size={14} className="tree-icon-dir" /> : <Folder size={14} className="tree-icon-dir" />) : <FileCode2 size={14} className="tree-icon-file" />}
            <span className="tree-name">{node.name}</span>
          </button>
          {openDir && render(node.children, depth + 1)}
        </div>
      )
    })

  return (
    <PanelShell title={t('files.title')} onClose={onClose} className="files-shell" right={
      <>
        {files && <span className="panel-meta">{t('format.fileCount', { count: total.toLocaleString('en-US') })}</span>}
        <button type="button" className="icon-btn icon-btn-xs" title={t('common.refresh')} aria-label={t('common.refresh')} data-testid="files-refresh" onClick={() => { void load() }}>
          <RefreshCw size={14} />
        </button>
      </>
    }>
      <div className="tree">
        {files === null && !error && <div className="panel-empty">{t('common.loading')}</div>}
        {error && <div className="panel-error" data-testid="files-error">{error}</div>}
        {files && tree.length === 0 && <div className="panel-empty">{t('files.emptyDir')}</div>}
        {render(tree, 0)}
      </div>
      <div className="file-preview">
        {selected ? (
          <>
            <div className="file-preview-head">
              <span className="file-preview-path" title={selected.path}>{selected.path}</span>
              <button type="button" className="btn btn-ghost" data-testid="file-reference" title={t('files.referenceTitle')}
                onClick={() => onInsert(`@${selected.path} `)}>
                <AtSign size={13} />{t('files.reference')}
              </button>
            </div>
            <pre className="file-preview-body" data-testid="file-preview">{selected.content}</pre>
          </>
        ) : (
          <div className="panel-empty">{t('files.emptyPreviewBefore')} <code>@src/app.ts</code> {t('files.emptyPreviewAfter')}</div>
        )}
      </div>
    </PanelShell>
  )
}
