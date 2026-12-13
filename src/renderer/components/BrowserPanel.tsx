// 内置浏览器面板：预览本机的开发服务器。页面跑在独立的 session 里，只能打开本机地址。
import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, ExternalLink, Loader2, RefreshCw, Globe, CircleAlert } from 'lucide-react'
import type { ThreadData } from '../logic/threads'
import { api, errorMessage } from '../api'
import { PanelShell } from './PanelShell'
import { isLocalUrl } from '../../shared/local-url'
import { useI18n } from '../i18n'

type ToastLevel = 'info' | 'success' | 'error'

/** 面板外部要求打开某个地址：Agent 调了 open_preview，或者用户点了发现的地址 */
export interface BrowserRequest {
  url: string
  /** 每次请求递增，同一个地址连着请求两次也能触发 */
  n: number
}

/** webview 上我们用到的方法。Electron 的类型在渲染层不方便直接引用，这里只列用到的；元素本身还是普通 HTMLElement */
interface WebviewMethods {
  canGoBack(): boolean
  canGoForward(): boolean
  goBack(): void
  goForward(): void
  reload(): void
  stop(): void
  getURL(): string
  loadURL(url: string): Promise<void>
}
type Webview = HTMLElement & WebviewMethods

/** webview 事件里带的数据 */
interface WebviewDetail {
  url?: string
  isMainFrame?: boolean
  errorDescription?: string
  errorCode?: number
}

/** 监听一个 webview 事件，把 detail 取出来交给回调。返回取消监听的函数 */
function listen(el: HTMLElement, type: string, listener: (detail: WebviewDetail) => void): () => void {
  const handler = (event: Event): void => listener(((event as CustomEvent<WebviewDetail>).detail ?? {}) as WebviewDetail)
  el.addEventListener(type, handler)
  return () => el.removeEventListener(type, handler)
}

/** 命令输出里出现的本机地址 */
const LOCAL_URL = /https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?(?:\/[^\s'"<>\\]*)?/gi
const PLACEHOLDER = 'http://localhost:5173'

export function BrowserPanel({ request, onClose, onToast }: { request: BrowserRequest | null; onClose: () => void; onToast: (message: string, level?: ToastLevel) => void }): React.JSX.Element {
  const { t } = useI18n()
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<Webview | null>(null)
  // webview 就绪了没有：没就绪只能设 src，就绪之后要用 loadURL
  const ready = useRef(false)
  const [address, setAddress] = useState(request?.url ?? '')
  const [current, setCurrent] = useState('')
  const [loading, setLoading] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [nav, setNav] = useState({ back: false, forward: false })
  const [servers, setServers] = useState<string[]>([])
  const [detected, setDetected] = useState<string[]>([])
  const tRef = useRef(t)
  tRef.current = t

  const syncNav = (): void => {
    const el = view.current
    if (el) setNav({ back: el.canGoBack(), forward: el.canGoForward() })
  }

  // webview 不能写成 JSX（类型里没有这个标签），手工建一个挂进去
  useEffect(() => {
    const el = document.createElement('webview') as Webview
    el.setAttribute('partition', 'preview')
    el.className = 'browser-view'
    if (request?.url && isLocalUrl(request.url)) el.setAttribute('src', request.url)
    host.current?.appendChild(el)
    view.current = el
    const offs = [
      listen(el, 'dom-ready', () => { ready.current = true }),
      listen(el, 'did-start-loading', () => { setLoading(true); setFailure(null) }),
      // 地址栏同步不靠 did-navigate / did-navigate-in-page：实测这两个事件在当前 Electron 里不触发。
      // 现在的做法是：外部请求打开时先把地址栏设成目标地址（见下面的 request effect），
      // loadURL 完成后再换成实际到达的地址（见 navigate）；页面内点链接跳转则由这里在加载结束时同步 current。
      listen(el, 'did-stop-loading', () => { setLoading(false); syncNav(); setCurrent(el.getURL()) }),
      // 子资源（图片、字体）加载失败不算打不开页面，只看主框架
      listen(el, 'did-fail-load', (detail) => {
        if (!detail.isMainFrame) return
        setLoading(false)
        setFailure(tRef.current('browser.loadFailedCode', { detail: detail.errorDescription || tRef.current('browser.loadFailed'), code: detail.errorCode ?? '' }))
      })
    ]
    return () => {
      for (const off of offs) off()
      el.remove()
      view.current = null
      ready.current = false
    }
    // 只建一次；之后的地址变化走下面的导航
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /**
   * 打开一个地址。webview 只认第一次的 src：页面加载过之后再改 src 属性不会跳转，得走 loadURL
   * （否则在地址栏输入新地址、或者 Agent 第二次打开预览，都会没有反应）
   */
  const navigate = (url: string): void => {
    const el = view.current
    if (!el) return
    if (!ready.current) {
      el.setAttribute('src', url)
      return
    }
    el.loadURL(url).then(
      // 页面到了：地址栏换成实际到达的地址（中途跳转过的也算）
      () => setAddress(el.getURL()),
      (err: unknown) => {
        // 打不开（端口上没有服务、地址不安全……）：这种失败不一定触发 did-fail-load，在这里把原因显示出来
        setLoading(false)
        setFailure(String((err as Error)?.message ?? err).replace(/^Error invoking remote method '[^']*':\s*(Error:\s*)?/, ''))
      }
    )
  }

  // 外部要求打开新地址（Agent 又打开了预览）：地址栏先换成这个地址，页面跳过去之后显示的就是它
  useEffect(() => {
    if (request?.url) { setAddress(request.url); navigate(request.url) }
  }, [request?.n]) // eslint-disable-line react-hooks/exhaustive-deps

  // 找出本机在跑的开发服务器；再看命令输出里有没有冒出地址
  useEffect(() => {
    let cancelled = false
    api().detectDevServers().then((list) => { if (!cancelled) setServers(list) }).catch(() => { /* 探测不到就算了 */ })
    const unsubscribe = api().onChatEvent((event) => {
      if (event.type !== 'terminal:data') return
      const found = [...event.data.matchAll(LOCAL_URL)].map((match) => match[0].replace(/[.,;:)]$/, ''))
      if (found.length) setDetected((prev) => [...new Set([...prev, ...found])].slice(-8))
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  const go = (url: string): void => {
    const target = url.trim()
    if (!target) return
    // 内置浏览器只开本机地址；别的地址交给系统浏览器
    if (!isLocalUrl(target)) {
      if (/^https?:\/\//i.test(target)) {
        api().openExternal(target).catch((err: unknown) => onToast(errorMessage(err), 'error'))
        onToast(t('browser.externalToast'))
      } else {
        onToast(t('browser.localOnly'), 'error')
      }
      return
    }
    setFailure(null)
    navigate(target)
  }

  const submit = (): void => {
    let target = address.trim()
    // 少写了协议的补上（localhost:5173 → http://localhost:5173）。
    // 注意 localhost:5173 里的冒号不是协议分隔符：只有带了 :// 才算写了协议
    if (target && !/^[a-z][a-z0-9+.-]*:\/\//i.test(target)) target = `http://${target}`
    setAddress(target)
    go(target)
  }

  const candidates = [...new Set([...detected, ...servers])].filter((url) => url !== current)

  return (
    <PanelShell title={t('browser.title')} onClose={onClose} noScroll className="browser-shell">
      <form className="browser-bar" onSubmit={(event) => { event.preventDefault(); submit() }}>
        <button type="button" className="icon-btn icon-btn-xs" aria-label={t('browser.back')} title={t('browser.back')} disabled={!nav.back}
          onClick={() => { view.current?.goBack(); setTimeout(syncNav, 200) }}><ArrowLeft size={15} /></button>
        <button type="button" className="icon-btn icon-btn-xs" aria-label={t('browser.forward')} title={t('browser.forward')} disabled={!nav.forward}
          onClick={() => { view.current?.goForward(); setTimeout(syncNav, 200) }}><ArrowRight size={15} /></button>
        <button type="button" className="icon-btn icon-btn-xs" aria-label={loading ? t('browser.stopLoading') : t('common.refresh')} title={loading ? t('browser.stopLoading') : t('common.refresh')} data-testid="browser-refresh"
          onClick={() => { if (loading) view.current?.stop(); else view.current?.reload() }}>
          {loading ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
        </button>
        <input className="browser-address" data-testid="browser-address" value={address} placeholder={PLACEHOLDER} aria-label={t('browser.address')} spellCheck={false}
          onChange={(event) => setAddress(event.target.value)} />
        <button type="button" className="icon-btn icon-btn-xs" aria-label={t('browser.openExternal')} title={t('browser.openExternal')} data-testid="browser-open-external"
          onClick={() => { if (current) api().openExternal(current).catch((err: unknown) => onToast(errorMessage(err), 'error')) }}>
          <ExternalLink size={14} />
        </button>
      </form>
      <div className="browser-stage">
        <div className="browser-host" ref={host} />
        {failure && (
          <div className="browser-overlay" data-testid="browser-error">
            <CircleAlert size={18} />
            <div>
              <b>{t('browser.cantOpen')}</b>
              <p>{failure}</p>
              <p>{t('browser.cantOpenHint')}</p>
            </div>
            <button type="button" className="btn" onClick={() => { setFailure(null); view.current?.reload() }}>{t('common.retry')}</button>
          </div>
        )}
        {!current && !loading && (
          <div className="browser-overlay browser-start" data-testid="browser-start">
            <Globe size={22} />
            <div>
              <b>{t('browser.previewTitle')}</b>
              <p>{t('browser.previewHint')}</p>
              {candidates.length > 0 && (
                <div className="browser-candidates">
                  <span>{t('browser.foundAddresses')}</span>
                  {candidates.map((url) => (
                    <button key={url} type="button" className="chip" data-testid="browser-candidate" onClick={() => { setAddress(url); go(url) }}>{url}</button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </PanelShell>
  )
}
