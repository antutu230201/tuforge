/**
 * TuForge 评估运行器
 * 用法: TUFORGE_BASE_URL=... TUFORGE_API_KEY=... TUFORGE_MODEL=... npx tsx eval/run.ts
 * 每个任务：临时目录放初始文件 → agent 干活 → 跑验证命令 → 记录成功/token/耗时
 */
import { execFile } from 'node:child_process'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runAgent } from '../src/agent/loop'
import { createTools } from '../src/agent/tools'
import { OpenAICompatProvider } from '../src/agent/providers/openai-compat'
import { TASKS } from './tasks'

function check(workspace: string, command: string): Promise<boolean> {
  return new Promise((resolvePromise) => {
    execFile('/bin/sh', ['-c', command], { cwd: workspace, timeout: 30_000 }, (err) =>
      resolvePromise(!err)
    )
  })
}

async function main(): Promise<void> {
  const baseUrl = process.env.TUFORGE_BASE_URL
  const model = process.env.TUFORGE_MODEL
  if (!baseUrl || !model) {
    console.error('请设置 TUFORGE_BASE_URL 和 TUFORGE_MODEL（TUFORGE_API_KEY 可选）')
    process.exit(1)
  }

  console.log(`模型: ${model} @ ${baseUrl}\n`)
  let passed = 0
  let totalTokens = 0

  for (const task of TASKS) {
    const workspace = await mkdtemp(join(tmpdir(), `tuforge-eval-${task.id}-`))
    for (const [name, content] of Object.entries(task.files)) {
      await writeFile(join(workspace, name), content)
    }
    const provider = new OpenAICompatProvider({
      id: 'eval',
      baseUrl,
      apiKey: process.env.TUFORGE_API_KEY ?? 'none',
      model
    })
    const started = Date.now()
    let steps = 0
    try {
      await runAgent(
        { provider, tools: createTools(workspace), maxSteps: 15, approve: async () => true },
        [
          { role: 'system', content: '你是 TuForge 编程 agent。先查看文件再修改，改完跑命令验证。新建 JS 文件先看项目模块风格：没有 package.json、或 package.json 没写 "type": "module" 时，.js 按 CommonJS 加载，必须用 module.exports 导出（例如 module.exports = { greet }），不要用 ESM 的 export，写了会加载报错。写完用 node -e \'require("./文件")\' 或项目自己的测试验证能加载、函数能调用，再汇报完成。' },
          { role: 'user', content: task.prompt }
        ],
        (e) => {
          if (e.type === 'tool-start') steps++
        }
      )
    } catch (err) {
      console.log(`✗ ${task.name} — agent 出错: ${err instanceof Error ? err.message : err}`)
      continue
    }
    const ok = await check(workspace, task.check)
    const seconds = ((Date.now() - started) / 1000).toFixed(1)
    totalTokens += provider.totalUsage.totalTokens
    if (ok) passed++
    console.log(
      `${ok ? '✓' : '✗'} ${task.name} — ${steps} 次工具调用, ${provider.totalUsage.totalTokens} tokens, ${seconds}s`
    )
  }

  console.log(`\n结果: ${passed}/${TASKS.length} 通过, 总用量 ${totalTokens} tokens`)
}

main()
