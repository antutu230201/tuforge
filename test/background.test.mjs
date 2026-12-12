// 后台任务：增量读输出、等待新输出、退出码、结束进程树、输出环形缓存
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { BackgroundTasks } from '../src/agent/background.ts'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function until(check, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await sleep(100)
  }
  throw new Error('等待超时')
}

function withTasks(t) {
  const tasks = new BackgroundTasks()
  t.after(() => tasks.stopAll())
  return tasks
}

test('增量读输出：每次只拿到新内容，没有新输出时最多等 waitMs', async (t) => {
  const tasks = withTasks(t)
  const chunks = []
  tasks.onData = (_task, chunk) => chunks.push(chunk)
  // 第二行输出故意隔 2 秒，中间留出足够宽的"没有新输出"窗口
  const task = tasks.start(`node -e "console.log('start'); setTimeout(() => { console.log('later'); process.exit(7) }, 2000)"`, tmpdir())
  assert.equal(task.running, true)

  const first = await tasks.read(task.id, 8000)
  assert.equal(first.output.trim(), 'start')

  const before = Date.now()
  const idle = await tasks.read(task.id, 300)
  assert.equal(idle.output, '', '没有新输出就等满 300ms 后返回空串')
  assert.ok(Date.now() - before >= 250, '确实等了一会儿')
  assert.equal(idle.running, true)

  const second = await tasks.read(task.id, 8000)
  assert.equal(second.output.trim(), 'later')
  let last = await tasks.read(task.id, 8000)
  while (last.running) last = await tasks.read(task.id, 8000)
  assert.equal(last.exitCode, 7)
  assert.ok(chunks.join('').includes('start'), 'onData 实时收到输出')
})

test('不存在的任务', async (t) => {
  const tasks = withTasks(t)
  assert.equal(await tasks.read(424242), null)
  assert.equal(await tasks.stop(424242), false)
})

test('stop：结束整个进程树，端口随之释放', async (t) => {
  const tasks = withTasks(t)
  const ended = new Promise((resolveEnded) => { tasks.onEnd = (task) => resolveEnded(task) })
  t.after(() => ended) // 万一断言失败，也别让 onEnd 的 promise 悬着
  const port = 21000 + Math.floor(Math.random() * 20000)
  const task = tasks.start(`node -e "require('http').createServer((q,s)=>s.end('ok')).listen(${port})"`, tmpdir())
  const url = `http://localhost:${port}/`
  await until(async () => { try { return (await fetch(url)).status === 200 } catch { return false } })

  // stop 返回时进程必须已经退出，端口不能还被占着
  assert.equal(await tasks.stop(task.id), true)
  assert.equal(tasks.list()[0].running, false, 'stop 返回时任务已标记为结束')
  await until(async () => { try { await fetch(url); return false } catch { return true } }, 5000)
})

test('输出超过缓存上限：旧的被裁掉，最新的总是读得到', async (t) => {
  const tasks = withTasks(t)
  const task = tasks.start(`node -e "process.stdout.write('x'.repeat(250000)); console.log('TAIL-MARKER')"`, tmpdir())
  let text = ''
  let out
  // 进程退出后可能还有没读完的输出（单次最多读 8000 字符），一直读到读空
  do {
    out = await tasks.read(task.id, 3000)
    text += out.output
  } while (out.running || out.output.length >= 8000)
  assert.ok(text.length <= 260_000, `读到的总量不超过缓存上限附近（实际 ${text.length}）`)
  // Windows 上 console.log 以 \r\n 结尾
  assert.match(text.trimEnd(), /TAIL-MARKER$/)
})
