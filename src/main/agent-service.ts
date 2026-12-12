import { app, dialog, ipcMain, type BrowserWindow } from 'electron'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { runAgent } from '../agent/loop'
import { loadProjectMemory } from '../agent/context'
import { createTools } from '../agent/tools'
import { OpenAICompatProvider, PRESETS } from '../agent/providers/openai-compat'
import type { Message, ToolCall } from '../agent/types'

export interface Settings {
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

  ipcMain.handle('chat:send', async (event, sessionId: string, text: string) => {
    let history = histories.get(sessionId) ?? [{ role: 'system', content: SYSTEM_PROMPT }]
    const settings = loadSettings()
    if (!settings.apiKey) throw new Error('请先在设置里填 API Key')
    if (!settings.workspace) throw new Error('请先选择工作区目录')

    const provider = new OpenAICompatProvider({
      id: settings.preset,
      baseUrl: settings.baseUrl,
      apiKey: settings.apiKey,
      model: settings.model
    })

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
          approve: (call: ToolCall) =>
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
