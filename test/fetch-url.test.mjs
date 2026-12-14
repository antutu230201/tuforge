// fetch_url：公网抓取转文本、本机/内网拦截、跳转复检、内容类型与截断
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fetchUrl, htmlToText, isPrivateHostname, isPrivateIp } from '../src/agent/fetch-url.ts'
import { createTools } from '../src/agent/tools/index.ts'
import { tempDir, cleanup } from './helpers.mjs'

const publicDns = async () => [{ address: '93.184.216.34' }]
const htmlResponse = (html, init = {}) =>
  new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, ...init })

test('私有地址判断：回环/内网/链路本地/云元数据都算私有，公网不算', () => {
  for (const ip of ['127.0.0.1', '10.0.0.5', '172.16.1.1', '172.31.255.1', '192.168.1.1', '169.254.169.254', '0.0.0.0', '::1', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1']) {
    assert.equal(isPrivateIp(ip), true, ip)
  }
  for (const ip of ['93.184.216.34', '8.8.8.8', '172.32.0.1', '2606:4700:4700::1111']) {
    assert.equal(isPrivateIp(ip), false, ip)
  }
  assert.equal(isPrivateHostname('localhost'), true)
  assert.equal(isPrivateHostname('foo.local'), true)
  assert.equal(isPrivateHostname('example.com'), false)
})

test('抓公开网页：HTML 转纯文本，带标题，去脚本，保留链接', async () => {
  const fetchImpl = async () =>
    htmlResponse(
      '<html><head><title>示例 &amp; 文档</title><style>.x{}</style></head><body>' +
        '<nav>导航噪音</nav><h1>标题一</h1><p>正文 &lt;重点&gt;</p>' +
        '<script>alert(1)</script><p>看<a href="https://example.com/more">更多</a></p></body></html>'
    )
  const out = await fetchUrl('https://example.com/docs', { fetchImpl, lookupImpl: publicDns })
  assert.match(out, /标题：示例 & 文档/)
  assert.match(out, /标题一/)
  assert.match(out, /正文 <重点>/)
  assert.match(out, /更多 \(https:\/\/example\.com\/more\)/)
  assert.doesNotMatch(out, /alert|导航噪音/)
})

test('本机/内网地址直接拒绝，不发请求', async () => {
  let called = false
  const fetchImpl = async () => {
    called = true
    return htmlResponse('x')
  }
  for (const url of ['http://localhost:3000/', 'http://127.0.0.1/admin', 'http://192.168.1.1/', 'http://169.254.169.254/latest/meta-data/', 'http://[::1]/']) {
    await assert.rejects(() => fetchUrl(url, { fetchImpl, lookupImpl: publicDns }), /拒绝抓取本机\/内网地址/, url)
  }
  assert.equal(called, false)
})

test('域名解析到内网也拒绝；非 http 协议和带密码地址拒绝', async () => {
  const fetchImpl = async () => htmlResponse('x')
  await assert.rejects(
    () => fetchUrl('https://evil.example.com/', { fetchImpl, lookupImpl: async () => [{ address: '10.1.2.3' }] }),
    /解析到了本机\/内网地址/
  )
  await assert.rejects(() => fetchUrl('file:///etc/passwd', { fetchImpl, lookupImpl: publicDns }), /只支持 http\/https/)
  await assert.rejects(() => fetchUrl('https://user:pass@example.com/', { fetchImpl, lookupImpl: publicDns }), /不能带账号密码/)
  await assert.rejects(() => fetchUrl('不是地址', { fetchImpl, lookupImpl: publicDns }), /地址不合法/)
})

test('跳转到内网被拦，正常跳转跟随', async () => {
  const toPrivate = async () => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:8080/' } })
  await assert.rejects(() => fetchUrl('https://example.com/', { fetchImpl: toPrivate, lookupImpl: publicDns }), /拒绝抓取本机\/内网地址/)

  let hops = 0
  const toPublic = async () => {
    hops++
    return hops === 1
      ? new Response(null, { status: 301, headers: { location: '/new' } })
      : htmlResponse('<title>新页</title><p>到了</p>')
  }
  const out = await fetchUrl('https://example.com/old', { fetchImpl: toPublic, lookupImpl: publicDns })
  assert.match(out, /地址：https:\/\/example\.com\/new/)
  assert.match(out, /到了/)
})

test('非文本内容、HTTP 错误、无正文都明确报错；长正文截断', async () => {
  const png = async () => new Response(new Uint8Array([1, 2]), { status: 200, headers: { 'content-type': 'image/png' } })
  await assert.rejects(() => fetchUrl('https://example.com/a.png', { fetchImpl: png, lookupImpl: publicDns }), /不是文本内容/)

  const notFound = async () => new Response('nope', { status: 404, statusText: 'Not Found' })
  await assert.rejects(() => fetchUrl('https://example.com/x', { fetchImpl: notFound, lookupImpl: publicDns }), /404/)

  const empty = async () => htmlResponse('<html><body><script>render()</script></body></html>')
  await assert.rejects(() => fetchUrl('https://example.com/app', { fetchImpl: empty, lookupImpl: publicDns }), /没有可读文本/)

  const long = async () => new Response('字'.repeat(40_000), { status: 200, headers: { 'content-type': 'text/plain' } })
  const out = await fetchUrl('https://example.com/long.txt', { fetchImpl: long, lookupImpl: publicDns })
  assert.match(out, /已截断，共 40000 字符/)
})

test('htmlToText：实体与块级换行', () => {
  const { title, text } = htmlToText('<title>T</title><p>一&#x4e2d;文</p><ul><li>甲</li><li>乙</li></ul>')
  assert.equal(title, 'T')
  assert.match(text, /一中文/)
  assert.match(text, /- 甲/)
  assert.match(text, /- 乙/)
})

test('工具注册：fetch_url 需要审批，执行走注入的抓取', async (t) => {
  const dir = tempDir()
  t.after(() => cleanup(dir))
  const tools = createTools(dir, {
    fetchUrl: { fetchImpl: async () => htmlResponse('<p>你好</p>'), lookupImpl: publicDns }
  })
  const found = tools.find((x) => x.name === 'fetch_url')
  assert.ok(found, '缺少 fetch_url 工具')
  assert.equal(found.requiresApproval, true)
  assert.match(await found.execute({ url: 'https://example.com/' }), /你好/)
})
