// fetch_url 工具的抓取逻辑：借鉴 Claude Code 的 WebFetch，
// 让 agent 能直接读公开网页（文档、报错页、Release 说明），不用靠 run_command curl。
// 安全边界：只抓公网 http/https；本机/内网/链路本地地址一律拒绝（防 SSRF 探内网），
// 重定向每一跳都重新校验；带账号密码的 URL 拒绝；响应限大小、限时间、只收文本类内容。
// 说明：校验时解析 DNS 并检查解析结果，但真正连接时系统会再解析一次，
// 理论上挡不住 DNS rebinding 的竞态——所以工具本身仍走审批，用户能看到要抓的地址。

import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'

const MAX_BYTES = 2 * 1024 * 1024 // 响应体上限，超过就截断读取
const MAX_TEXT = 30_000 // 回喂给模型的正文上限，与其他工具一致
const TIMEOUT_MS = 15_000
const MAX_REDIRECTS = 3

export type FetchImpl = (url: string, init: RequestInit) => Promise<Response>
export type LookupImpl = (hostname: string) => Promise<Array<{ address: string }>>

export interface FetchUrlOptions {
  /** 测试注入：假的 fetch / DNS 解析，生产环境用全局 fetch 和系统 DNS */
  fetchImpl?: FetchImpl
  lookupImpl?: LookupImpl
}

/** IPv4/IPv6 是否属于本机、内网、链路本地等不应被 agent 抓取的范围 */
export function isPrivateIp(ip: string): boolean {
  const kind = isIP(ip)
  if (kind === 4) {
    const [a, b] = ip.split('.').map(Number)
    return (
      a === 0 || // 0.0.0.0/8 本机
      a === 10 || // 私有
      a === 127 || // 回环
      (a === 169 && b === 254) || // 链路本地（含云元数据 169.254.169.254）
      (a === 172 && b >= 16 && b <= 31) || // 私有
      (a === 192 && b === 168) || // 私有
      (a === 100 && b >= 64 && b <= 127) || // CGNAT 共享地址空间
      a >= 224 // 组播/保留
    )
  }
  if (kind === 6) {
    const lower = ip.toLowerCase()
    if (lower === '::1' || lower === '::') return true // 回环/未指定
    if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) return true // fe80::/10 链路本地
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true // fc00::/7 唯一本地
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower) // IPv4 映射地址按 IPv4 判断
    if (mapped) return isPrivateIp(mapped[1])
    return false
  }
  return true // 解析不出来的一律当不安全
}

/** 主机名本身是否明显指向本机/内网（不查 DNS 的快速判断） */
export function isPrivateHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true
  if (isIP(host)) return isPrivateIp(host)
  return false
}

async function assertPublicUrl(url: URL, lookupImpl: LookupImpl): Promise<void> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`只支持 http/https 地址，不支持 ${url.protocol}`)
  }
  if (url.username || url.password) throw new Error('地址里不能带账号密码')
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (isPrivateHostname(host)) {
    throw new Error(`拒绝抓取本机/内网地址：${url.hostname}（fetch_url 只读公开网页；本地服务请用 open_preview 预览）`)
  }
  if (!isIP(host)) {
    // 域名可能解析到内网（内网域名、被污染的解析），查一遍解析结果再放行
    let addresses: Array<{ address: string }>
    try {
      addresses = await lookupImpl(host)
    } catch {
      throw new Error(`域名解析失败：${host}`)
    }
    if (addresses.length === 0 || addresses.some((a) => isPrivateIp(a.address))) {
      throw new Error(`拒绝抓取：${host} 解析到了本机/内网地址`)
    }
  }
}

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', mdash: '—', ndash: '–', hellip: '…'
}

function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const code = parseInt(body.slice(2), 16)
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole
    }
    if (body.startsWith('#')) {
      const code = parseInt(body.slice(1), 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole
    }
    return ENTITIES[body] ?? whole
  })
}

/** 把 HTML 粗转成可读纯文本：去掉脚本/样式，块级标签换行，保留链接目标 */
export function htmlToText(html: string): { title: string; text: string } {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)
  const title = titleMatch ? decodeEntities(titleMatch[1].replace(/\s+/g, ' ').trim()) : ''
  let body = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|svg|iframe|form|nav|footer|header)[\s\S]*?<\/\1>/gi, '')
    .replace(/<a\s[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, inner: string) => {
      const label = inner.replace(/<[^>]+>/g, '').trim()
      return label && !href.startsWith('#') ? `${label} (${href})` : label
    })
    .replace(/<(br|hr)\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|li|tr|h[1-6]|blockquote|pre|table)>/gi, '\n')
    // HTML 允许省略 </p> </li> 等闭合标签，开标签也换行，避免段落黏成一行
    .replace(/<(p|div|section|article|tr|h[1-6]|blockquote|pre|table)(\s[^>]*)?>/gi, '\n')
    .replace(/<li(\s[^>]*)?>/gi, '\n- ')
    .replace(/<[^>]+>/g, '')
  body = decodeEntities(body)
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line, i, arr) => line !== '' || (i > 0 && arr[i - 1] !== ''))
    .join('\n')
    .trim()
  return { title, text: body }
}

async function readBodyLimited(res: Response): Promise<string> {
  if (!res.body) return res.text()
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let total = 0
  let out = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > MAX_BYTES) {
      out += decoder.decode(value.subarray(0, value.byteLength - (total - MAX_BYTES)), { stream: true })
      await reader.cancel().catch(() => undefined)
      out += '\n…[响应太大，已截断]'
      break
    }
    out += decoder.decode(value, { stream: true })
  }
  return out + decoder.decode()
}

export async function fetchUrl(rawUrl: string, options: FetchUrlOptions = {}, signal?: AbortSignal): Promise<string> {
  const fetchImpl: FetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init))
  const lookupImpl: LookupImpl =
    options.lookupImpl ?? (async (hostname) => lookup(hostname, { all: true }))

  let url: URL
  try {
    url = new URL(rawUrl.trim())
  } catch {
    throw new Error(`地址不合法：${rawUrl}`)
  }

  for (let hop = 0; ; hop++) {
    await assertPublicUrl(url, lookupImpl)
    const timeout = AbortSignal.timeout(TIMEOUT_MS)
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
    let res: Response
    try {
      res = await fetchImpl(url.toString(), {
        redirect: 'manual',
        signal: combined,
        headers: { 'user-agent': 'TuForge/0.4 fetch_url', accept: 'text/html,text/plain,application/json;q=0.9,*/*;q=0.5' }
      })
    } catch (err) {
      if (signal?.aborted) throw new Error('抓取已被用户停止')
      if (timeout.aborted) throw new Error(`抓取超时（${TIMEOUT_MS / 1000} 秒）：${url}`)
      throw new Error(`抓取失败：${err instanceof Error ? err.message : String(err)}`)
    }

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location')
      if (!location) throw new Error(`服务器返回 ${res.status} 但没有跳转地址`)
      if (hop >= MAX_REDIRECTS) throw new Error(`跳转次数超过 ${MAX_REDIRECTS} 次，停止抓取`)
      url = new URL(location, url) // 下一轮循环重新做公网校验，跳转到内网一样被拦
      continue
    }
    if (!res.ok) throw new Error(`服务器返回 ${res.status} ${res.statusText}：${url}`)

    const contentType = (res.headers.get('content-type') ?? '').toLowerCase()
    const isText =
      contentType === '' ||
      contentType.startsWith('text/') ||
      contentType.includes('json') ||
      contentType.includes('xml') ||
      contentType.includes('javascript')
    if (!isText) throw new Error(`这个地址返回的不是文本内容（${contentType}），fetch_url 读不了`)

    const raw = await readBodyLimited(res)
    const looksHtml = contentType.includes('html') || /^\s*<(?:!doctype|html)[\s>]/i.test(raw)
    let text: string
    let title = ''
    if (looksHtml) {
      ;({ title, text } = htmlToText(raw))
    } else {
      text = raw.trim()
    }
    if (!text) throw new Error(`抓到了页面但没有可读文本：${url}（可能是需要 JS 渲染的页面）`)
    const truncated = text.length > MAX_TEXT
    const head = [title ? `标题：${title}` : '', `地址：${url}`].filter(Boolean).join('\n')
    return `${head}\n\n${truncated ? text.slice(0, MAX_TEXT) + `\n…[已截断，共 ${text.length} 字符]` : text}`
  }
}
