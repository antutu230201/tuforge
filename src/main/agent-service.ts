import { app, dialog, ipcMain, net, type BrowserWindow } from 'electron'
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync, cpSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { homedir } from 'node:os'
import { runAgent } from '../agent/loop'
import { loadProjectMemory, loadSkills } from '../agent/context'
import { loadMcpTools } from '../agent/mcp'
import { execFile } from 'node:child_process'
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
新建 JS 文件先看项目模块风格；没有 package.json 时用 CommonJS（module.exports），不要用 ESM export。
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
  ipcMain.handle('workspace:read', (_e, rel: string) => {
    const ws = loadSettings().workspace
    if (!ws) return '未选择工作区'
    const full = resolve(ws, rel)
    if (full !== resolve(ws) && !full.startsWith(resolve(ws) + sep)) return '路径超出工作区，已拦截'
    try {
      if (statSync(full).isDirectory()) return '（目录）'
      const buf = readFileSync(full)
      if (buf.includes(0)) return '（二进制文件，不预览）'
      return buf.toString('utf8').slice(0, 60000)
    } catch (e) { return '读取失败：' + (e instanceof Error ? e.message : String(e)) }
  })
  ipcMain.handle('terminal:run', (_e, cmd: string) => new Promise<string>((res) => {
    execFile(process.platform === 'win32' ? 'cmd' : 'sh', process.platform === 'win32' ? ['/c', cmd] : ['-c', cmd],
      { cwd: loadSettings().workspace || undefined, timeout: 60_000, maxBuffer: 5 * 1024 * 1024 },
      (err, stdout, stderr) => res((stdout + stderr) || (err ? err.message : '(无输出)')))
  }))
  ipcMain.handle('git:panel', () => new Promise<string>((res) => {
    const ws = loadSettings().workspace
    if (!ws) return res('未选择工作区')
    execFile('git', ['status', '--short'], { cwd: ws }, (_e1, status) => {
      execFile('git', ['diff'], { cwd: ws, maxBuffer: 5*1024*1024 }, (_e2, diff) => res(`改动文件:\n${status || '(无)'}\n${(diff||'').slice(0,30000)}`))
    })
  }))
  ipcMain.handle('checkpoint:restore', () => {
    const ws = loadSettings().workspace
    if (!ws) return '未选择工作区'
    const base = join(ws, '.tuforge-checkpoints')
    if (!existsSync(base)) return '暂无检查点'
    const dirs = readdirSync(base).sort()
    if (!dirs.length) return '暂无检查点'
    const latest = dirs[dirs.length - 1]
    cpSync(join(base, latest), ws, { recursive: true })
    return `已回滚到检查点 ${latest}`
  })
  ipcMain.handle('settings:test', async () => {
    const st = loadSettings()
    try {
      const r = await net.fetch(`${st.baseUrl}/models`, { headers: { Authorization: `Bearer ${st.apiKey}` } })
      if (!r.ok) return { ok: false, message: `HTTP ${r.status}` }
      const data = await r.json() as { data?: Array<{id:string}> }
      return { ok: true, models: (data.data ?? []).map((m)=>m.id).slice(0, 50) }
    } catch (e) { return { ok: false, message: e instanceof Error ? e.message : String(e) } }
  })
  ipcMain.handle('chat:send', async (event, sessionId: string, text: string, image?: string) => {
    let history = histories.get(sessionId) ?? [{ role: 'system', content: SYSTEM_PROMPT }]
    const settings = loadSettings()
    if (!settings.apiKey) throw new Error('请先在设置里填 API Key')
    if (!settings.workspace) throw new Error('请先选择工作区目录')

    currentAbort = new AbortController()
    const provider = new OpenAICompatProvider({
      id: settings.preset,
      baseUrl: settings.baseUrl,
      apiKey: settings.apiKey,
      model: settings.model,
      fetchImpl: net.fetch as typeof fetch
    })
    provider.signal = currentAbort.signal

    if (history.length === 1) {
      history[0] = { role: 'system', content: SYSTEM_PROMPT + (await loadProjectMemory(settings.workspace)) + (await loadSkills(settings.workspace)) }
    }
    history.push({ role: 'user', content: image ? [{ type: 'text', text }, { type: 'image_url', image_url: { url: image } }] : text })
    const send = (payload: unknown): void => event.sender.send('chat:event', payload)

    try {
      history = await runAgent(
        {
          provider,
          tools: [
            ...createTools(settings.workspace),
            ...(await loadMcpTools(settings.workspace)),
            {
              name: 'spawn_agent',
              description: '派一个子 agent 独立完成子任务（只读调研类），返回其结论。适合并行探索。',
              parameters: { type: 'object', properties: { task: { type: 'string' } }, required: ['task'] },
              requiresApproval: false,
              execute: async (args) => {
                const sub = await runAgent(
                  { provider, tools: createTools(settings.workspace).filter((t) => !t.requiresApproval), maxSteps: 12, approve: async () => false },
                  [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: String(args.task) }],
                  () => {}
                )
                const last = sub[sub.length - 1]?.content; return typeof last === 'string' ? last : '(子 agent 无输出)'
              }
            }
          ],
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
