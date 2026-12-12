// 离线演示模型：不联网、不要 API Key，按固定剧本驱动真实的 agent 主循环。
// 工具是真的（真列文件、真读文件、真改文件、真跑命令），只有"模型"是剧本。
// 用途：无 Key 体验完整流程、录制 README 演示、端到端测试。
import type { Message, ModelProvider, Tool, ToolCall, Usage } from '../types'

export interface MockOptions {
  /** 流式分片之间的间隔毫秒；0 表示不等待（测试用） */
  delayMs?: number
  /** 是否输出思考过程 */
  reasoning?: boolean
  /** 用户停止任务时中止输出 */
  signal?: AbortSignal
}

export const MOCK_ID = 'mock'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** 预览端口：调用时读取，方便测试换一个不冲突的端口 */
const previewPort = (): number => Number(process.env.TUFORGE_MOCK_PORT ?? 5173)

/** 预览用的最小开发服务器：只用 node 内置模块，任何机器都能跑。先打印就绪地址，和真实 dev server 的习惯一致 */
function devServerCommand(port: number): string {
  return (
    `node -e "console.log('dev server ready at http://localhost:${port}');` +
    `require('http').createServer((q,s)=>{` +
    `s.setHeader('content-type','text/html; charset=utf-8');` +
    `s.end('<h1>TuForge 预览</h1><p>本地开发服务器已启动</p>')}).listen(${port})"`
  )
}

/** 剧本能修的典型 bug：文件内容命中特征 → 给出 old_text / new_text / 验证命令 */
const FIXES = [
  {
    test: (c: string): boolean => /function add\([^)]*\)\s*\{[^}]*return a - b/.test(c),
    oldText: 'return a - b',
    newText: 'return a + b',
    note: '加法函数里写成了减法（`a - b`）',
    fixLine: '把 `return a - b` 改成了 `return a + b`',
    verify: (file: string): string => `node -e "const {add}=require('./${file}'); console.log('add(2,3) =', add(2,3))"`
  },
  {
    test: (c: string): boolean => c.includes('config.prot}'),
    oldText: 'config.prot}',
    newText: 'config.port}',
    note: '端口字段名拼错了（`prot` 应为 `port`）',
    fixLine: '把 `config.prot}` 改成了 `config.port}`',
    verify: (): string => 'node server.js'
  }
]

const SOURCE_EXT =/\.(js|mjs|cjs|ts|tsx|jsx|py|go|rs|java|c|cpp|rb|php|vue|css|html|json|md)$/i

function userTextOf(messages: Message[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') {
      const c = messages[i].content
      return typeof c === 'string' ? c : (c.find((p) => p.text)?.text ?? '')
    }
  }
  return ''
}

/** 找出最后一条工具结果对应的工具名，以及它是否出错 */
function describeLast(messages: Message[]): { name: string; failed: boolean } {
  const last = messages[messages.length - 1]
  const result = last.toolResult
  if (last.role !== 'tool' || !result) return { name: '', failed: false }
  for (let i = messages.length - 2; i >= 0; i--) {
    const hit = messages[i].toolCalls?.find((c) => c.id === result.toolCallId)
    if (hit) return { name: hit.name, failed: result.isError }
  }
  return { name: '', failed: result.isError }
}

/** 从用户话里点名的文件找起，找不到就取列表里第一个源码文件 */
export function pickFile(prompt: string, listing: string): string | null {
  const files = listing.split('\n').map((s) => s.trim()).filter(Boolean)
  for (const name of prompt.match(/[\w./\\-]+\.[a-z]{1,6}/gi) ?? []) {
    const base = name.split(/[\\/]/).pop()!.toLowerCase()
    const hit = files.find((f) => {
      const lower = f.toLowerCase()
      return lower === base || lower.endsWith('/' + base)
    })
    if (hit) return hit
  }
  return files.find((f) => SOURCE_EXT.test(f) && !/lock/i.test(f)) ?? files[0] ?? null
}

const isSmallTalk = (text: string): boolean =>
  /^(你好|您好|hi|hello|嗨|在吗|你是谁|介绍一下你自己|谢谢|thanks|test|测试)[\s!！。.？?]*$/i.test(text.trim()) ||
  (text.trim().length < 24 && /[？?]$/.test(text.trim()) && !/\.\w{1,6}\b/.test(text))

const wantsPreview = (text: string): boolean => /预览|开发服务器|dev\s*server|启动.*服务/i.test(text)
const wantsReadme = (text: string): boolean => /readme|文档/i.test(text)

export class MockProvider implements ModelProvider {
  id = MOCK_ID
  lastUsage: Usage | null = null
  totalUsage: Usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 }
  private seq = 0
  private readPath: string | null = null
  private listing = ''
  private fix: (typeof FIXES)[number] | null = null
  private wrote: string | null = null
  private taskId: number | null = null
  private previewUrl: string | null = null
  private hasPlan = false
  private verifyOutput: string | null = null

  constructor(private options: MockOptions = {}) {}

  async chat(
    messages: Message[],
    tools: Tool[],
    onToken?: (text: string) => void,
    onReasoning?: (text: string) => void
  ): Promise<Message> {
    const prompt = userTextOf(messages)
    const { name: lastName, failed } = describeLast(messages)
    const result = messages[messages.length - 1]?.content
    const output = typeof result === 'string' ? result : ''
    const has = (tool: string): boolean => tools.some((t) => t.name === tool)
    const call = (name: string, args: Record<string, unknown>): ToolCall => ({ id: `mock_${++this.seq}`, name, arguments: args })
    const step = (title: string, status: string): { title: string; status: string } => ({ title, status })

    const say = async (text: string, calls: ToolCall[] = [], think = ''): Promise<Message> => {
      if (this.options.reasoning && onReasoning) await this.emit(think, onReasoning)
      await this.emit(text, onToken)
      const promptTokens = Math.ceil(messages.reduce((n, m) => n + (typeof m.content === 'string' ? m.content.length : 200), 0) / 2)
      const completionTokens = Math.ceil((text.length + think.length) / 2) + calls.length * 40
      this.lastUsage = { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens }
      this.totalUsage.promptTokens += promptTokens
      this.totalUsage.completionTokens += completionTokens
      this.totalUsage.totalTokens += promptTokens + completionTokens
      return { role: 'assistant', content: text, toolCalls: calls.length ? calls : undefined }
    }

    // 没给工具的调用是上下文压缩的摘要请求：给一份朴素的备忘即可
    if (!tools.length) {
      const lines = messages
        .filter((m) => m.role !== 'system')
        .map((m) => (typeof m.content === 'string' ? m.content : ''))
        .join('\n')
        .slice(0, 1200)
      return say(`## 工作备忘\n${lines}`)
    }

    const file = this.readPath?.replace(/\.[^.]+$/, '').replace(/\\/g, '/') ?? 'index'
    const shown = (): string => (this.verifyOutput ?? output).trim().split('\n').slice(-5).join('\n') || '(无输出)'
    const final = async (): Promise<Message> => {
      if (this.hasPlan) {
        this.hasPlan = false
        return say('', [
          call('update_plan', {
            steps: [step('了解项目结构', 'done'), step('定位并修改问题', 'done'), step('运行命令验证', 'done')]
          })
        ])
      }
      if (this.fix) return say(`修好了。${this.fix.note}，${this.fix.fixLine}，只动了一处。\n\n验证结果：\n\n\`\`\`console\n${shown()}\n\`\`\`\n\n> 当前是离线演示模式（按固定剧本工作）。填入 API Key 后即可处理真实任务。`)
      if (this.taskId !== null) return say(`开发服务器已在后台运行（任务 ${this.taskId}），预览已经打开：${this.previewUrl}\n\n> 当前是离线演示模式。填入 API Key 后即可处理真实任务。`)
      if (this.wrote) return say(`已创建 \`${this.wrote}\`。\n\n\`\`\`console\n${shown()}\n\`\`\`\n\n> 当前是离线演示模式。填入 API Key 后即可处理真实任务。`)
      return say(`我看过了 \`${this.readPath ?? '项目'}\`，没有发现剧本里能修的问题。\n\n\`\`\`console\n${shown()}\n\`\`\`\n\n> 当前是离线演示模式，只会处理固定几类任务（如 \`math.js\` 里加法写成减法）。填入 API Key 后即可处理真实任务。`)
    }

    if (!lastName) {
      if (isSmallTalk(prompt)) {
        return say('你好！我现在是**离线演示模式**：不需要 API Key，但只会按固定剧本走流程（看结构 → 读文件 → 改一处典型 bug → 跑验证）。\n\n想看完整效果，在工作区放一个带 bug 的 `math.js`，然后对我说："math.js 里的 add 函数有 bug，修好它"。')
      }
      return say('我先看一下项目结构。', [call('list_files', {})], `用户的需求：${prompt.slice(0, 60)}。先列文件了解项目。`)
    }

    if (failed) {
      return say(`工具 \`${lastName}\` 没执行成功：\n\n\`\`\`console\n${output.slice(0, 300)}\n\`\`\`\n\n演示模式下我不会重试，换个说法再试一次吧。`)
    }

    switch (lastName) {
      case 'list_files': {
        this.listing = output
        const target = pickFile(prompt, output)
        if (!target) return say('这个工作区是空的，没有可读的文件。')
        this.readPath = target
        const named = new RegExp(target.split(/[\\/]/).pop()!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(prompt)
        return say(named ? `找到你说的 \`${target}\`，先读一下。` : `从 \`${target}\` 看起，先读一下。`, [call('read_file', { path: target })], `列表里挑一个相关文件读。`)
      }
      case 'read_file': {
        const fix = FIXES.find((f) => f.test(output))
        const plan = [call('update_plan', { steps: [step('了解项目结构', 'done'), step('定位并修改问题', 'doing'), step('运行命令验证', 'pending')] })]
        if (fix) {
          this.fix = fix
          this.hasPlan = true
          return say(`定位到问题：${fix.note}，改一下。`, [...plan, call('edit_file', { path: this.readPath, old_text: fix.oldText, new_text: fix.newText })], `读到的内容和预期一致，问题就在这一行。`)
        }
        if (wantsPreview(prompt) && has('run_command')) {
          this.hasPlan = true
          const port = previewPort()
          this.previewUrl = `http://localhost:${port}`
          return say('我在后台启动一个本地开发服务器。', [...plan, call('run_command', { command: devServerCommand(port), background: true })])
        }
        if (wantsReadme(prompt) && has('write_file')) {
          this.wrote = 'README.md'
          this.hasPlan = true
          const body = `# 我的项目\n\n## 运行\n\n\`\`\`bash\nnpm install\nnpm test\n\`\`\`\n\n## 文件\n\n${this.listing.split('\n').slice(0, 12).map((f) => `- \`${f}\``).join('\n')}\n`
          return say('给项目补一份 README。', [...plan, call('write_file', { path: 'README.md', content: body })])
        }
        return say('这个文件没有明显问题，我跑一下命令确认项目状态。', [call('run_command', { command: 'git status --short' })])
      }
      case 'edit_file':
      case 'write_file':
        return say('改好了，跑一下验证。', [call('run_command', { command: this.fix ? this.fix.verify(file) : 'git status --short' })])
      case 'run_command': {
        const started = /^已在后台启动（任务 (\d+)）/m.exec(output)
        if (started) {
          this.taskId = Number(started[1])
          return say('服务器在后台启动了，等它输出就绪信息。', [call('read_output', { task_id: this.taskId, wait_ms: 1500 })])
        }
        this.verifyOutput = output
        return final()
      }
      case 'read_output':
        if (this.previewUrl) return say('开发服务器已经在监听，打开内置浏览器预览。', [call('open_preview', { url: this.previewUrl })])
        return final()
      case 'update_plan':
      case 'open_preview':
        return final()
      default:
        return final()
    }
  }

  /** 按小片流式输出，模拟真实模型的打字节奏 */
  private async emit(text: string, onText?: (t: string) => void): Promise<void> {
    if (!onText) return
    for (let i = 0; i < text.length; i += 3) {
      if (this.options.signal?.aborted) throw new Error('输出被中止')
      onText(text.slice(i, i + 3))
      if (this.options.delayMs) await sleep(this.options.delayMs)
    }
  }
}
