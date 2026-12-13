// 云端同步（GitHub Gist 版）：把服务商/模型/主题/语言等设置同步到用户自己的私密 Gist。
// 铁律：API Key 和 GitHub Token 绝不进同步内容——打包时按白名单挑字段，
// 拉取时也按白名单过滤，远端文件里就算混进了密钥字段也会被丢掉。
// Token 只存在本地 settings.json，只用来调 GitHub API，不进日志和截图。

/** 同步的设置字段（白名单）。workspace 是本机路径，不同步 */
export interface SyncSettings {
  preset?: string
  baseUrl?: string
  model?: string
  permissionMode?: string
  reasoningEffort?: string
  voiceModel?: string
  worktreeSetup?: string
  worktreeCarryChanges?: boolean
}

/** 同步的界面偏好（白名单） */
export interface SyncPrefs {
  theme?: string
  language?: string
  fontSize?: number
  isolation?: string
}

export interface SyncPayload {
  version: 1
  /** 这份内容生成的时间（毫秒）；冲突判断就看它 */
  updatedAt: number
  settings: SyncSettings
  prefs: SyncPrefs
}

export type SyncErrorCode = 'no-token' | 'no-gist' | 'auth' | 'not-found' | 'bad-payload' | 'network' | 'http'

export type SyncResult =
  | { status: 'ok'; gistId: string; updatedAt: number; payload?: SyncPayload }
  | { status: 'conflict'; gistId: string; remoteUpdatedAt: number }
  | { status: 'error'; code: SyncErrorCode; httpStatus?: number }

export const SYNC_FILE = 'tuforge-settings.json'
const API = 'https://api.github.com'

const SETTINGS_KEYS = ['preset', 'baseUrl', 'model', 'permissionMode', 'reasoningEffort', 'voiceModel', 'worktreeSetup', 'worktreeCarryChanges'] as const
const PREFS_KEYS = ['theme', 'language', 'fontSize', 'isolation'] as const

function pick<T extends object>(source: T | undefined, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (!source || typeof source !== 'object') return out
  for (const key of keys) {
    const value = (source as Record<string, unknown>)[key]
    if (value !== undefined && value !== null && value !== '') out[key] = value
  }
  return out
}

/** 按白名单打包本机设置；传进来的对象里有 apiKey/githubToken 也会被丢掉 */
export function buildSyncPayload(settings: object, prefs: object, now: number = Date.now()): SyncPayload {
  return {
    version: 1,
    updatedAt: now,
    settings: pick(settings, SETTINGS_KEYS) as SyncSettings,
    prefs: pick(prefs, PREFS_KEYS) as SyncPrefs
  }
}

/** 解析远端文件；格式不对返回 null。密钥类字段一律过滤掉 */
export function parseSyncPayload(text: string): SyncPayload | null {
  try {
    const raw = JSON.parse(text) as Partial<SyncPayload>
    if (raw.version !== 1 || typeof raw.updatedAt !== 'number') return null
    return {
      version: 1,
      updatedAt: raw.updatedAt,
      settings: pick(raw.settings ?? {}, SETTINGS_KEYS) as SyncSettings,
      prefs: pick(raw.prefs ?? {}, PREFS_KEYS) as SyncPrefs
    }
  } catch {
    return null
  }
}

interface GistResponse {
  id?: string
  files?: Record<string, { content?: string }>
}

async function request(fetchImpl: typeof fetch, token: string, method: string, path: string, body?: unknown): Promise<{ res: Response; data: GistResponse }> {
  const res = await fetchImpl(`${API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000)
  })
  const data = (await res.json().catch(() => ({}))) as GistResponse
  return { res, data }
}

function httpError(status: number): SyncResult {
  if (status === 401 || status === 403) return { status: 'error', code: 'auth', httpStatus: status }
  if (status === 404) return { status: 'error', code: 'not-found', httpStatus: status }
  return { status: 'error', code: 'http', httpStatus: status }
}

async function fetchRemote(fetchImpl: typeof fetch, token: string, gistId: string): Promise<{ payload: SyncPayload } | { error: SyncResult }> {
  const { res, data } = await request(fetchImpl, token, 'GET', `/gists/${encodeURIComponent(gistId)}`)
  if (!res.ok) return { error: httpError(res.status) }
  const content = data.files?.[SYNC_FILE]?.content
  const payload = content ? parseSyncPayload(content) : null
  if (!payload) return { error: { status: 'error', code: 'bad-payload' } }
  return { payload }
}

export interface PushOptions {
  token: string
  /** 已有的 Gist id；空表示第一次推送，新建一个私密 Gist */
  gistId?: string
  payload: SyncPayload
  /** 上次同步成功时远端内容的 updatedAt；远端比它新说明别处改过，先报冲突 */
  baseUpdatedAt?: number
  /** 用户确认过冲突后强行覆盖 */
  force?: boolean
  fetchImpl?: typeof fetch
}

export async function pushSync(options: PushOptions): Promise<SyncResult> {
  const fetchImpl = options.fetchImpl ?? fetch
  if (!options.token) return { status: 'error', code: 'no-token' }
  const body = {
    description: 'TuForge 设置同步（不含 API Key）',
    public: false,
    files: { [SYNC_FILE]: { content: JSON.stringify(options.payload, null, 2) } }
  }
  try {
    if (options.gistId) {
      if (!options.force) {
        const remote = await fetchRemote(fetchImpl, options.token, options.gistId)
        if ('error' in remote) return remote.error
        if (remote.payload.updatedAt > (options.baseUpdatedAt ?? 0)) {
          return { status: 'conflict', gistId: options.gistId, remoteUpdatedAt: remote.payload.updatedAt }
        }
      }
      const { res, data } = await request(fetchImpl, options.token, 'PATCH', `/gists/${encodeURIComponent(options.gistId)}`, body)
      if (!res.ok) return httpError(res.status)
      return { status: 'ok', gistId: data.id ?? options.gistId, updatedAt: options.payload.updatedAt }
    }
    const { res, data } = await request(fetchImpl, options.token, 'POST', '/gists', body)
    if (!res.ok) return httpError(res.status)
    if (!data.id) return { status: 'error', code: 'bad-payload' }
    return { status: 'ok', gistId: data.id, updatedAt: options.payload.updatedAt }
  } catch {
    return { status: 'error', code: 'network' }
  }
}

export interface PullOptions {
  token: string
  gistId?: string
  /** 上次同步成功时远端内容的 updatedAt */
  baseUpdatedAt?: number
  /** 本机设置最近一次改动的时间；比 base 新说明本机也改过 */
  localUpdatedAt?: number
  /** 用户确认过冲突后强行用远端覆盖本机 */
  force?: boolean
  fetchImpl?: typeof fetch
}

export async function pullSync(options: PullOptions): Promise<SyncResult> {
  const fetchImpl = options.fetchImpl ?? fetch
  if (!options.token) return { status: 'error', code: 'no-token' }
  if (!options.gistId) return { status: 'error', code: 'no-gist' }
  try {
    const remote = await fetchRemote(fetchImpl, options.token, options.gistId)
    if ('error' in remote) return remote.error
    const base = options.baseUpdatedAt ?? 0
    const localChanged = (options.localUpdatedAt ?? 0) > base
    const remoteChanged = remote.payload.updatedAt > base
    // 两边都改过、或者远端其实比本机旧：拉取会盖掉本机更新的设置，先让用户确认
    if (!options.force && localChanged && (remoteChanged || remote.payload.updatedAt < (options.localUpdatedAt ?? 0))) {
      return { status: 'conflict', gistId: options.gistId, remoteUpdatedAt: remote.payload.updatedAt }
    }
    return { status: 'ok', gistId: options.gistId, updatedAt: remote.payload.updatedAt, payload: remote.payload }
  } catch {
    return { status: 'error', code: 'network' }
  }
}
