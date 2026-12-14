// 应用数据落盘：settings.json（服务商配置）和 sessions.json（各线程的对话历史与元信息）。
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { PRESETS } from '../agent/providers/openai-compat'
import type { Message } from '../agent/types'
import type { IsolationMode, LegacyThread, Settings, ThreadState, WorktreeInfo } from '../shared/types'
import { titleFromMessage } from '../shared/title'

/** 界面上把 API Key 打码后的样子；保存时看到它就保留原来的 Key */
export const MASKED_KEY = '••••••'

/** 先写临时文件再改名，避免写一半崩溃把文件写坏 */
export function writeFileAtomic(file: string, data: string): void {
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, data, 'utf8')
  renameSync(tmp, file)
}

const FALLBACK_SETTINGS: Settings = {
  preset: 'bailian',
  baseUrl: PRESETS.bailian.baseUrl,
  apiKey: '',
  model: PRESETS.bailian.model,
  workspace: ''
}

export function loadSettings(file: string): Settings {
  try {
    if (existsSync(file)) return { ...FALLBACK_SETTINGS, ...(JSON.parse(readFileSync(file, 'utf8')) as Partial<Settings>) }
  } catch { /* 配置损坏则用默认值 */ }
  return { ...FALLBACK_SETTINGS }
}

/** 同步元信息不算"本机设置改动"，改它们不刷新 settingsUpdatedAt，免得误报拉取冲突 */
const SYNC_META_KEYS = new Set(['githubToken', 'gistId', 'syncBaseUpdatedAt', 'settingsUpdatedAt'])

/** 合并保存；apiKey / githubToken 传的是打码串或空串时保留原来的（清除 Token 走专用 IPC） */
export function saveSettings(file: string, patch: Partial<Settings>): Settings {
  const current = loadSettings(file)
  const merged = { ...current, ...patch }
  if (!patch.apiKey || patch.apiKey === MASKED_KEY) merged.apiKey = current.apiKey
  if (!patch.githubToken || patch.githubToken === MASKED_KEY) merged.githubToken = current.githubToken
  // 拉取同步时界面会把 settingsUpdatedAt 对齐到远端时间，那种情况别覆盖
  if (patch.settingsUpdatedAt === undefined && Object.keys(patch).some((key) => !SYNC_META_KEYS.has(key))) {
    merged.settingsUpdatedAt = Date.now()
  }
  writeFileAtomic(file, JSON.stringify(merged, null, 2))
  return merged
}

/** 清除本地存的 GitHub Token（saveSettings 里空串表示"不改"，清除单独走这里） */
export function clearGithubToken(file: string): void {
  const settings = loadSettings(file)
  delete settings.githubToken
  writeFileAtomic(file, JSON.stringify(settings, null, 2))
}

/** 给界面看的配置：不把完整 Key / Token 发回去 */
export function publicSettings(settings: Settings): Settings {
  return {
    ...settings,
    apiKey: settings.apiKey ? MASKED_KEY : '',
    githubToken: settings.githubToken ? MASKED_KEY : ''
  }
}

export interface SessionMeta {
  /** 线程绑定的项目目录。第一次发消息时定下来，之后在设置里切换工作区不影响旧线程 */
  workspace?: string
  isolation?: IsolationMode
  worktree?: WorktreeInfo
  /** 最近一次运行的状态，重启后据此恢复侧栏状态点 */
  state?: ThreadState
  /** 这个线程用的模型名（并行派发时各线程不同） */
  model?: string
  /** 并行派发组 id */
  parallelGroupId?: string
}

export interface StoredSession {
  messages: Message[]
  /** 没存过的老数据没有标题：显示时从第一条用户消息推 */
  title?: string
  meta?: SessionMeta
  createdAt: number
  updatedAt: number
}

interface SessionsFile {
  version: 2
  sessions: Record<string, StoredSession>
}

/** 老数据可能缺标题、时间字段：读进来时补齐，使用处就不用到处判空 */
function normalize(raw: Partial<StoredSession>, fallbackTime: number): StoredSession {
  const time = (value: unknown): number => (typeof value === 'number' && value > 0 ? value : fallbackTime)
  return {
    messages: Array.isArray(raw.messages) ? raw.messages : [],
    title: typeof raw.title === 'string' ? raw.title : undefined,
    meta: raw.meta,
    createdAt: time(raw.createdAt),
    updatedAt: time(raw.updatedAt)
  }
}

export class SessionStore {
  private constructor(
    private readonly file: string,
    private sessions: Record<string, StoredSession>
  ) {}

  static load(file: string): SessionStore {
    let sessions: Record<string, StoredSession> = {}
    try {
      if (existsSync(file)) {
        // 老数据没有时间字段：用文件的修改时间当它们的时间
        const fileTime = statSync(file).mtimeMs
        const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
        const entries = Object.entries(raw)
        // 旧格式（v0.3 及之前）是 { 线程ID: 消息数组 }，新格式带 version
        const legacy = entries.length > 0 && entries.every(([, value]) => Array.isArray(value))
        const stored: Record<string, Partial<StoredSession>> = legacy
          ? Object.fromEntries(entries.map(([id, messages]) => [id, { messages: messages as Message[] }]))
          : ((raw as unknown as SessionsFile).sessions ?? {})
        sessions = Object.fromEntries(Object.entries(stored).map(([id, session]) => [id, normalize(session, fileTime)]))
      }
    } catch {
      sessions = {}
    }
    const store = new SessionStore(file, sessions)
    // 上次退出时还在跑的任务不可能还在跑：标成阻塞，让用户知道那个线程没跑完
    let interrupted = false
    for (const session of Object.values(store.sessions)) {
      const status = session.meta?.state?.status
      if (status === 'running' || status === 'awaiting') {
        session.meta = {
          ...session.meta,
          state: { status: 'blocked', detail: '应用退出时这个任务没有跑完，可以重试', startedAt: session.meta?.state?.startedAt }
        }
        interrupted = true
      }
    }
    if (interrupted) store.save()
    return store
  }

  has(id: string): boolean {
    return Boolean(this.sessions[id])
  }

  ids(): string[] {
    return Object.keys(this.sessions)
  }

  messages(id: string): Message[] {
    return this.sessions[id]?.messages ?? []
  }

  /** 读元信息；没有就给一个空的（不落盘，直到调用 update） */
  meta(id: string): SessionMeta {
    return this.sessions[id]?.meta ?? {}
  }

  /** 一条线程的完整记录，只读 */
  entry(id: string): Readonly<StoredSession> | undefined {
    const session = this.sessions[id]
    return session ? { ...session } : undefined
  }

  /** 所有有运行状态的线程：启动时用来恢复侧栏状态点 */
  states(): Record<string, ThreadState> {
    const out: Record<string, ThreadState> = {}
    for (const [id, session] of Object.entries(this.sessions)) {
      if (session.meta?.state) out[id] = session.meta.state
    }
    return out
  }

  /** 更新一条线程；之前没有就建一条。会刷新"最近更新时间" */
  update(id: string, patch: { messages?: Message[]; meta?: Partial<SessionMeta>; title?: string }): void {
    const now = Date.now()
    const current = this.sessions[id] ?? { messages: [], createdAt: now, updatedAt: now }
    this.sessions[id] = {
      ...current,
      ...(patch.title ? { title: patch.title } : {}),
      messages: patch.messages ?? current.messages,
      ...(current.meta || patch.meta ? { meta: { ...current.meta, ...patch.meta } } : {}),
      updatedAt: now
    }
    this.save()
  }

  /** 改标题。改名不算"有新动静"，不改变它在列表里的位置 */
  rename(id: string, title: string): void {
    const session = this.sessions[id]
    if (!session) return
    session.title = title
    this.save()
  }

  /**
   * 分叉一条线程：深拷贝历史到新 id，之后两条各走各的，互不影响。
   * 只保留项目目录和模型；运行状态、并行组、工作树不带过去——
   * 工作树是原线程独占的目录，两条线程共用会互相踩文件，分叉默认在本地目录跑。
   * 源不存在或新 id 已占用时返回 false，不动任何数据。
   */
  fork(sourceId: string, newId: string, title: string): boolean {
    const source = this.sessions[sourceId]
    if (!source || this.sessions[newId]) return false
    const now = Date.now()
    const meta: SessionMeta = {}
    if (source.meta?.workspace) meta.workspace = source.meta.workspace
    if (source.meta?.model) meta.model = source.meta.model
    meta.isolation = 'local'
    this.sessions[newId] = {
      // 消息里有嵌套的工具调用/图片，必须深拷贝，浅拷贝会让两条线程共享同一批对象
      messages: JSON.parse(JSON.stringify(source.messages)) as Message[],
      title,
      meta,
      createdAt: now,
      updatedAt: now
    }
    this.save()
    return true
  }

  remove(id: string): void {
    delete this.sessions[id]
    this.save()
  }

  save(): void {
    const data: SessionsFile = { version: 2, sessions: this.sessions }
    writeFileAtomic(this.file, JSON.stringify(data))
  }
}

/**
 * 把老版本存在浏览器里的会话搬进来。
 * 老版本有两份数据：这里的 sessions.json 存给模型看的历史（没有标题），浏览器里存界面上看到的记录（有标题）。
 * 所以已经存在的线程只补标题，历史以这边为准（更完整）。返回新导入的线程数。
 */
export function importLegacyThreads(store: SessionStore, threads: LegacyThread[]): number {
  let added = 0
  for (const thread of Array.isArray(threads) ? threads : []) {
    const id = typeof thread?.id === 'string' ? thread.id : ''
    if (!id) continue
    const title = typeof thread.title === 'string' ? thread.title.trim() : ''
    if (store.has(id)) {
      if (title && title !== '新会话' && !store.entry(id)?.title) store.rename(id, title)
      continue
    }
    const messages: Message[] = []
    for (const item of Array.isArray(thread.items) ? thread.items : []) {
      if (!item || typeof item.text !== 'string' || !item.text.trim()) continue
      if (item.kind === 'user') messages.push({ role: 'user', content: item.text })
      // 旧界面用 ▍ 标记正在输出，存下来的有时还带着
      else if (item.kind === 'assistant') messages.push({ role: 'assistant', content: item.text.replace(/▍$/, '') })
    }
    // 一句用户发言都没有的不算会话
    if (!messages.some((m) => m.role === 'user')) continue
    store.update(id, { messages, title: title && title !== '新会话' ? title : titleFromMessage(String(messages[0].content)) })
    added++
  }
  return added
}
