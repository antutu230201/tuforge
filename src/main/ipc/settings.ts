// 设置、工作区选择、版本之类的 IPC
import { app, dialog, shell } from 'electron'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join, resolve, sep } from 'node:path'
import type { Settings } from '../../shared/types'
import { MOCK_ID } from '../../agent/providers/mock'
import { clearGithubToken, loadSettings, publicSettings, saveSettings } from '../store'
import type { AppContext } from '../context'
import { transcribeAudio } from '../../agent/transcribe'
import { listExtensions } from '../../agent/extensions'
import { installMarketplaceItem, marketplaceStatus, uninstallMarketplaceItem } from '../../agent/marketplace'
import { buildSyncPayload, pullSync, pushSync, type SyncPrefs } from '../../agent/gist-sync'
import { handle, requireString, trustMainWindow } from './util'
import { COST_BUTLER_ID, costButlerConfig } from '../mcp-local'

/** 从 cc-switch / Claude Code / Codex 的现有配置里读服务商信息（只读本地文件） */
function importExistingConfig(): { baseUrl: string; apiKey: string; model: string; source: string } | null {
  const home = homedir()
  const candidates = [join(home, '.cc-switch', 'config.json'), join(home, '.claude', 'settings.json'), join(home, '.codex', 'auth.json')]
  for (const file of candidates) {
    try {
      if (!existsSync(file)) continue
      const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, any>
      const env = raw.env ?? {}
      const baseUrl = env.ANTHROPIC_BASE_URL || env.OPENAI_BASE_URL || raw.baseUrl || raw.base_url || ''
      const apiKey = env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY || env.OPENAI_API_KEY || raw.apiKey || raw.OPENAI_API_KEY || ''
      const model = env.ANTHROPIC_MODEL || raw.model || ''
      if (baseUrl || apiKey) return { baseUrl, apiKey, model, source: file }
    } catch { /* 解析失败，试下一个 */ }
  }
  // Codex 的 config.toml 兜底
  try {
    const toml = join(homedir(), '.codex', 'config.toml')
    if (existsSync(toml)) {
      const text = readFileSync(toml, 'utf8')
      const baseUrl = text.match(/base_url\s*=\s*"([^"]+)"/)?.[1] ?? ''
      const model = text.match(/^model\s*=\s*"([^"]+)"/m)?.[1] ?? ''
      if (baseUrl) return { baseUrl, apiKey: '', model, source: toml }
    }
  } catch { /* 忽略 */ }
  return null
}

export function registerSettingsIpc(ctx: AppContext): void {
  const trusted = trustMainWindow(ctx.getWindow)

  handle(trusted, 'settings:get', () => publicSettings(loadSettings(ctx.settingsFile)))

  handle(trusted, 'settings:save', (patch: Partial<Settings>) => {
    if (!patch || typeof patch !== 'object') throw new Error('设置格式不对')
    saveSettings(ctx.settingsFile, patch)
    return publicSettings(loadSettings(ctx.settingsFile))
  })

  handle(trusted, 'settings:test', async () => {
    const s = loadSettings(ctx.settingsFile)
    // 离线演示模式不联网
    if (s.preset === MOCK_ID) return { ok: true, models: ['离线演示（无需联网）'] }
    try {
      const r = await ctx.fetch(`${s.baseUrl}/models`, {
        headers: { Authorization: `Bearer ${s.apiKey}` },
        signal: AbortSignal.timeout(15_000)
      })
      if (!r.ok) return { ok: false, message: `HTTP ${r.status}` }
      const data = (await r.json()) as { data?: Array<{ id: string }> }
      return { ok: true, models: (data.data ?? []).map((m) => m.id).slice(0, 50) }
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) }
    }
  })

  handle(trusted, 'settings:import-ccswitch', () => importExistingConfig())

  /** 语音转写：走当前服务商的 OpenAI 兼容 /audio/transcriptions，Key 只在主进程里 */
  handle(trusted, 'voice:transcribe', async (audioBase64: string, mimeType: string) => {
    const s = loadSettings(ctx.settingsFile)
    if (s.preset === MOCK_ID) throw new Error('离线演示模式没有语音转写。切到真实服务商并填好 Key，或用系统输入法的语音输入。')
    const audio = Buffer.from(requireString(audioBase64, '录音'), 'base64')
    if (audio.length > 25 * 1024 * 1024) throw new Error('录音太长了，控制在一分钟以内再试。')
    return transcribeAudio({
      baseUrl: s.baseUrl, apiKey: s.apiKey, model: s.voiceModel || 'whisper-1',
      audio, mimeType: requireString(mimeType, '录音格式'), fetchImpl: ctx.fetch
    })
  })

  /** 插件清单：当前工作区会加载的 Skills / MCP（只读配置，不启动子进程） */
  handle(trusted, 'extensions:list', () => listExtensions(loadSettings(ctx.settingsFile).workspace))

  /** 插件市场（本地精选清单）：安装/卸载只写 ~/.tuforge，不联网下载 */
  handle(trusted, 'marketplace:list', () => marketplaceStatus())
  handle(trusted, 'marketplace:install', (id: string) => {
    const pluginId = requireString(id, '插件')
    // 成本管家随应用内置：装的时候写内置配置，不写清单里的 npx 兜底
    const builtin = pluginId === COST_BUTLER_ID ? costButlerConfig() ?? undefined : undefined
    return installMarketplaceItem(pluginId, homedir(), builtin)
  })
  handle(trusted, 'marketplace:uninstall', (id: string) => uninstallMarketplaceItem(requireString(id, '插件')))

  /**
   * 云端同步（GitHub Gist）：Token 只在主进程从本地设置里取，不进同步内容。
   * 界面传上来的只有偏好（主题/语言等）和是否强行覆盖；冲突时把决定权还给界面确认。
   */
  handle(trusted, 'sync:push', async (prefs: SyncPrefs, force?: boolean) => {
    const s = loadSettings(ctx.settingsFile)
    const result = await pushSync({
      token: s.githubToken ?? '', gistId: s.gistId, baseUpdatedAt: s.syncBaseUpdatedAt,
      payload: buildSyncPayload(s, prefs ?? {}), force: Boolean(force), fetchImpl: ctx.fetch
    })
    if (result.status === 'ok') saveSettings(ctx.settingsFile, { gistId: result.gistId, syncBaseUpdatedAt: result.updatedAt })
    return result
  })

  handle(trusted, 'sync:pull', async (force?: boolean) => {
    const s = loadSettings(ctx.settingsFile)
    return pullSync({
      token: s.githubToken ?? '', gistId: s.gistId, baseUpdatedAt: s.syncBaseUpdatedAt,
      localUpdatedAt: s.settingsUpdatedAt, force: Boolean(force), fetchImpl: ctx.fetch
    })
  })

  /** 清除本地存的 GitHub Token（保存接口里空串表示"不改"，清除必须走这里） */
  handle(trusted, 'sync:clear-token', () => {
    clearGithubToken(ctx.settingsFile)
    return publicSettings(loadSettings(ctx.settingsFile))
  })

  handle(trusted, 'workspace:pick', async () => {
    const win = ctx.getWindow()
    const options: Electron.OpenDialogOptions = { properties: ['openDirectory'] }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    return result.canceled ? '' : result.filePaths[0]
  })

  handle(trusted, 'app:version', () => app.getVersion())

  /**
   * 导出文件（对话导出为 Markdown）。
   * 不走渲染层的 blob 下载：中文文件名在 Linux 的 Electron 里会丢，存下来叫 "download"。
   * 主进程弹保存对话框，用户选哪存哪；取消返回空串。
   */
  handle(trusted, 'app:export-file', async (filename: string, content: string) => {
    const name = basename(requireString(filename, '文件名')).replace(/[\\/:*?"<>|]/g, '_') || 'tuforge-任务.md'
    const text = requireString(content, '文件内容')
    if (text.length > 10 * 1024 * 1024) throw new Error('导出内容太大了')
    // 自动化/无头环境兜底：设了导出目录就直写，不弹系统保存框
    // （Windows 上保存框拦截不生效时自动化会卡死；渲染层改不了主进程环境变量）
    const exportDir = process.env.TUFORGE_EXPORT_DIR
    if (exportDir) {
      await mkdir(exportDir, { recursive: true })
      const target = join(exportDir, name)
      await writeFile(target, text, 'utf8')
      return target
    }
    const win = ctx.getWindow()
    const options: Electron.SaveDialogOptions = {
      defaultPath: join(app.getPath('downloads'), name),
      filters: [{ name: 'Markdown', extensions: ['md'] }]
    }
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return ''
    await writeFile(result.filePath, text, 'utf8')
    return result.filePath
  })

  /** 应用数据目录：设置、对话记录、成本账本、工作树都在这里。界面上给用户看看，方便备份 */
  handle(trusted, 'app:user-data', () => app.getPath('userData'))

  /** 在系统文件管理器里打开目录。只允许打开这个应用认识的目录（数据目录、工作区和工作树） */
  handle(trusted, 'app:reveal', (path: string) => {
    const target = resolve(requireString(path, '路径'))
    const known = [ctx.userData, ctx.worktreeRoot, ctx.settings().workspace]
    for (const session of ctx.store.ids()) {
      const meta = ctx.store.meta(session)
      if (meta.workspace) known.push(meta.workspace)
      if (meta.worktree) known.push(meta.worktree.path)
    }
    const allowed = known.some((dir) => dir && (target === resolve(dir) || target.startsWith(resolve(dir) + sep)))
    if (!allowed) throw new Error('只能打开工作区或工作树目录')
    void shell.openPath(target)
    return true
  })
}
