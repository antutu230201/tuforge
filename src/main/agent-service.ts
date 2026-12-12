import { app, dialog, ipcMain, type BrowserWindow } from 'electron'
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { runAgent } from '../agent/loop'
import { loadProjectMemory } from '../agent/context'
import { createTools } from '../agent/tools'
import { OpenAICompatProvider, PRESETS } from '../agent/providers/openai-compat'
import type { Message, ToolCall } from '../agent/types'

export interface Settings {
  permissionMode?: string
  preset: string
  baseUrl: string
  apiKey: string
  model: string
  workspace: string
}

const SYSTEM_PROMPT = `你是 TuForge，一个桌面编程 agent。
工作方式：先用 list_files / grep / read_file 了解代码，再用 edit_file 修改，最后用 run_command 跑测试验证。
原则：小步修改、改前先读、改后验证；不确定就先查，不要猜。回复用中文，简洁直接。`

function settingsPath(): string {
  return join(app.getPath('userData'), 'settings.json')
}

export function loadSettings(): Settings {
  const fallback: Settings = {
    preset: 'bailian',
    baseUrl: PRESETS.bailian.baseUrl,
    apiKey: '',
    model: PRESETS.bailian.model,
    workspace: ''
  }
  try {
    if (existsSync(settingsPath())) {
      return { ...fallback, ...JSON.parse(readFileSync(settingsPath(), 'utf8')) }
    }
  } catch { /* 配置损坏则用默认值 */ }
  return fallback
}

function sessionsPath(): string {
  return join(app.getPath('userData'), 'sessions.json')
}

function loadHistories(): Map<string, Message[]> {
  try {
    if (existsSync(sessionsPath())) {
      const raw = JSON.parse(readFileSync(sessionsPath(), 'utf8')) as Record<string, Message[]>
      return new Map(Object.entries(raw))
    }
  } catch { /* 损坏则从空开始 */ }
  return new Map()
}

export function registerAgentIpc(getWindow: () => BrowserWindow | null): void {
  const histories = loadHistories()
  const pendingApprovals = new Map<string, (ok: boolean) => void>()
  let currentAbort: AbortController | null = null
  const saveHistories = (): void => {
    writeFileSync(sessionsPath(), JSON.stringify(Object.fromEntries(histories)))
  }

  ipcMain.handle('settings:get', () => {
    const s = loadSettings()
    return { ...s, apiKey: s.apiKey ? '••••••' : '' } // 不把完整 Key 发回界面
  })

  ipcMain.handle('settings:save', (_e, next: Settings) => {
    const current = loadSettings()
    const merged = { ...current, ...next }
    if (!next.apiKey || next.apiKey === '••••••') merged.apiKey = current.apiKey
    writeFileSync(settingsPath(), JSON.stringify(merged, null, 2))
    return true
  })

  // 从 cc-switch / Claude Code / Codex 的现有配置导入服务商（只读本地文件）
  ipcMain.handle('settings:import-ccswitch', () => {
    const home = homedir()
    const candidates = [
      join(home, '.cc-switch', 'config.json'),
      join(home, '.claude', 'settings.json'),
      join(home, '.codex', 'auth.json')
    ]
    for (const file of candidates) {
      try {
        if (!existsSync(file)) continue
        const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, any>
        const env = raw.env ?? {}
        const baseUrl = env.ANTHROPIC_BASE_URL || env.OPENAI_BASE_URL || raw.baseUrl || raw.base_url || ''
        const apiKey = env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY || env.OPENAI_API_KEY || raw.apiKey || raw.OPENAI_API_KEY || ''
        const model = env.ANTHROPIC_MODEL || raw.model || ''
        if (baseUrl || apiKey) return { baseUrl, apiKey, model, source: file }
      } catch { /* 解析失败跳过 */ }
    }
    // Codex config.toml 兜底
    try {
      const toml = join(home, '.codex', 'config.toml')
      if (existsSync(toml)) {
        const text = readFileSync(toml, 'utf8')
        const baseUrl = text.match(/base_url\s*=\s*"([^"]+)"/)?.[1] ?? ''
        const model = text.match(/^model\s*=\s*"([^"]+)"/m)?.[1] ?? ''
        if (baseUrl) return { baseUrl, apiKey: '', model, source: toml }
      }
    } catch { /* 忽略 */ }
    return null
  })

  ipcMain.handle('workspace:pick', async () => {
    const win = getWindow()
    const result = win
      ? await dialog.showOpenDialog(win, { properties: ['openDirectory'] })
      : await dialog.showOpenDialog({ properties: ['openDirectory'] })
    return result.canceled ? '' : result.filePaths[0]
  })

  ipcMain.handle('chat:reset', (_e, sessionId: string) => {
    histories.delete(sessionId)
    saveHistories()
    return true
  })

  ipcMain.handle('approval:respond', (_e, id: string, ok: boolean) => {
    pendingApprovals.get(id)?.(ok)
    pendingApprovals.delete(id)
    return true
  })

  ipcMain.handle('chat:stop', () => { currentAbort?.abort(); return true })
  ipcMain.handle('workspace:files', () => {
    const ws = loadSettings().workspace
    if (!ws || !existsSync(ws)) return []
    const out: string[] = []
    const walk = (dir: string, depth: number): void => {
      if (depth > 3 || out.length > 300) return
      for (const name of readdirSync(dir)) {
        if (['node_modules','.git','out','dist','release'].includes(name)) continue
        const full = join(dir, name)
        try {
          if (statSync(full).isDirectory()) { out.push(full.slice(ws.length+1)+'/'); walk(full, depth+1) }
          else out.push(full.slice(ws.length+1))
        } catch { /* 跳过 */ }
      }
    }
    walk(ws, 0)
    return out
  })
  ipcMain.handle('chat:send', async (event, sessionId: string, text: string) => {
    let history = histories.get(sessionId) ?? [{ role: 'system', content: SYSTEM_PROMPT }]
    const settings = loadSettings()
    if (!settings.apiKey) throw new Error('请先在设置里填 API Key')
    if (!settings.workspace) throw new Error('请先选择工作区目录')

    currentAbort = new AbortController()
    const provider = new OpenAICompatProvider({
      id: settings.preset,
      baseUrl: settings.baseUrl,
      apiKey: settings.apiKey,
      model: settings.model
    })
    provider.signal = currentAbort.signal

    if (history.length === 1) {
      history[0] = { role: 'system', content: SYSTEM_PROMPT + (await loadProjectMemory(settings.workspace)) }
    }
    history.push({ role: 'user', content: text })
    const send = (payload: unknown): void => event.sender.send('chat:event', payload)

    try {
      history = await runAgent(
        {
          provider,
          tools: createTools(settings.workspace),
          maxSteps: 30,
          approve: (call: ToolCall) => settings.permissionMode === 'auto' ? Promise.resolve(true) :
            new Promise<boolean>((resolvePromise) => {
              pendingApprovals.set(call.id, resolvePromise)
              send({ type: 'approval-request', id: call.id, name: call.name, args: call.arguments })
            })
        },
        history,
        (e) => send(e)
      )
      histories.set(sessionId, history)
      saveHistories()
      send({ type: 'usage', usage: provider.totalUsage })
    } catch (err) {
      send({ type: 'error', message: err instanceof Error ? err.message : String(err) })
    }
    return true
  })
}
