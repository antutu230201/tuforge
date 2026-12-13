// 模型输出的 Markdown 渲染：代码高亮、清洗 HTML、链接交给系统浏览器。
import { useMemo, type MouseEvent } from 'react'
import { marked, type Tokens } from 'marked'
import hljs from 'highlight.js/lib/common'
import DOMPurify from 'dompurify'
import { t, useI18n, type Language } from '../i18n'

const escapeHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** 代码块复制按钮的语言。marked 的渲染器是全局的，解析前先设好（解析是同步的） */
let copyLang: Language = 'zh'

marked.use({
  gfm: true,
  // 聊天里单个换行就换行，不用非得空一行
  breaks: true,
  walkTokens(token) {
    // 模型输出里夹带的原始 HTML（<script>、<img onerror>…，包括它读到的文件内容）一律当文字显示。
    // 代码块和行内代码是 code 类型的 token，不经过这里，照常显示
    if (token.type === 'html') token.text = escapeHtml(token.text)
  },
  renderer: {
    code({ text, lang }: Tokens.Code): string {
      const language = lang && hljs.getLanguage(lang) ? lang : 'plaintext'
      const highlighted = hljs.getLanguage(language)
        ? hljs.highlight(text, { language }).value
        : escapeHtml(text)
      // 原始代码放进 data-code，复制按钮从这里取
      return (
        `<div class="codeblock"><div class="codeblock-bar"><span class="codeblock-lang">${escapeHtml(language)}</span>` +
        `<button type="button" class="code-copy" data-code="${escapeHtml(text)}">${t(copyLang, 'common.copy')}</button></div>` +
        `<pre><code class="hljs language-${escapeHtml(language)}">${highlighted}</code></pre></div>`
      )
    }
  }
})

/** 渲染并清洗。上面已经把原始 HTML 转义过了，这里是第二道防线 */
export function renderMarkdown(text: string, lang: Language = 'zh'): string {
  copyLang = lang
  try {
    return DOMPurify.sanitize(marked.parse(text, { async: false }) as string, {
      FORBID_TAGS: ['style', 'form', 'input', 'iframe', 'object', 'embed', 'video', 'audio'],
      FORBID_ATTR: ['style', 'target']
    })
  } catch {
    return `<p>${escapeHtml(text)}</p>`
  }
}

export function Markdown({ text, className = '' }: { text: string; className?: string }): React.JSX.Element {
  const { lang, t: tr } = useI18n()
  const html = useMemo(() => renderMarkdown(text, lang), [text, lang])

  const onClick = (event: MouseEvent<HTMLDivElement>): void => {
    const target = event.target as HTMLElement
    const copy = target.closest<HTMLButtonElement>('.code-copy')
    if (copy) {
      // 按钮是我们自己生成的，但以防万一，只认清洗后还带 data-code 的
      void navigator.clipboard.writeText(copy.dataset.code ?? '').then(() => {
        copy.textContent = tr('common.copied')
        setTimeout(() => { copy.textContent = tr('common.copy') }, 1500)
      })
      return
    }
    // 链接不在应用窗口里打开（否则整个界面会被导航走），http(s) 的交给系统浏览器
    const link = target.closest<HTMLAnchorElement>('a[href]')
    if (link) {
      event.preventDefault()
      const href = link.getAttribute('href') ?? ''
      if (/^https?:\/\//i.test(href)) void window.tuforge.openExternal(href)
    }
  }

  return <div className={`md ${className}`} onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />
}
