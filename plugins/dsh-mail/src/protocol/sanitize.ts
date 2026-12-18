import { Parser, type Handler } from 'htmlparser2'

/**
 * Mail HTML is untrusted. Produce an allowlisted, inert subtree for React rendering:
 * no scripts, styles, forms, embedded documents, event handlers or external resources.
 * Images lose their source unless a caller explicitly supplies an allowed inline map.
 */
const ALLOWED_TAGS = new Set(['p', 'div', 'span', 'br', 'hr', 'blockquote', 'pre', 'code', 'strong', 'b', 'em', 'i', 'u', 's', 'del', 'ins', 'sub', 'sup', 'small', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption', 'colgroup', 'col', 'a', 'img', 'center', 'font', 'mark'])
const VOID_TAGS = new Set(['br', 'hr', 'img', 'col'])
const DROP_WITH_CONTENT = new Set(['script', 'style', 'iframe', 'object', 'embed', 'template', 'noscript', 'svg', 'math', 'form', 'textarea', 'select', 'button', 'title', 'head', 'video', 'audio', 'canvas', 'xml'])
const SAFE_LINK = /^(https?:|mailto:)/i
const SAFE_CID = /^cid:([a-z0-9._%+@-]+)$/i

function escapeText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}
function escapeAttr(value: string): string {
  return escapeText(value).replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}
function safeClass(value: string): string {
  return value.split(/\s+/).filter(token => /^[a-z_][a-z0-9_-]{0,48}$/i.test(token)).slice(0, 8).join(' ')
}

export interface SanitizeOptions {
  /** Map of inline attachment content ids to already authorised data URLs. Only used when explicitly rendering. */
  inlineImages?: ReadonlyMap<string, string>
}

export function sanitizeMailHtml(html: string, options: SanitizeOptions = {}): { html: string; remoteImagesBlocked: number } {
  let out = ''
  let remoteImagesBlocked = 0
  let suppressed = 0
  let externalLinks = 0
  const stack: string[] = []

  const blocked = (name: string): boolean => DROP_WITH_CONTENT.has(name.toLowerCase())
  const handler: Partial<Handler> = {
    onopentag(rawName, attribs) {
      const name = rawName.toLowerCase()
      if (blocked(name)) {
        if (!VOID_TAGS.has(name)) suppressed += 1
        else if (name === 'svg' || name === 'math') suppressed += 0
        return
      }
      if (suppressed > 0 || !ALLOWED_TAGS.has(name)) return
      if (name === 'img') {
        const src = (attribs.src ?? '').trim()
        const cid = SAFE_CID.exec(src)
        const mapped = cid ? options.inlineImages?.get(cid[1] as string) : undefined
        if (mapped && mapped.startsWith('data:image/')) {
          out += `<img src="${escapeAttr(mapped)}" alt="${escapeAttr((attribs.alt ?? '').slice(0, 500))}" data-inline="true">`
        } else {
          // Even inline images are absent until the user elects to show remote content.
          remoteImagesBlocked += 1
          out += `<img data-blocked-src="${escapeAttr(src.slice(0, 2048))}" alt="${escapeAttr((attribs.alt ?? '图片已阻止').slice(0, 500))}" data-dsh-mail-blocked="image">`
        }
        return
      }
      let attrs = ''
      if (name === 'a') {
        const href = (attribs.href ?? '').trim()
        if (SAFE_LINK.test(href) && href.length <= 4096) {
          attrs += ` href="${escapeAttr(href)}"`
          // Do not leak an opener or referrer if the UI elects to open a vetted target later.
          attrs += ' rel="noopener noreferrer nofollow" target="_blank"'
          if (/^https?:/i.test(href)) externalLinks += 1
        }
      } else if (name === 'td' || name === 'th') {
        for (const key of ['colspan', 'rowspan'] as const) {
          const raw = attribs[key]
          if (raw && /^\d{1,2}$/.test(raw)) attrs += ` ${key}="${raw}"`
        }
      } else if (name === 'font') {
        if (attribs.color && /^#[0-9a-f]{3,8}$/i.test(attribs.color)) attrs += ` color="${attribs.color}"`
      }
      if (attribs.class) {
        const cls = safeClass(attribs.class)
        if (cls) attrs += ` class="${cls}"`
      }
      out += `<${name}${attrs}>`
      if (!VOID_TAGS.has(name)) stack.push(name)
    },
    ontext(text) {
      if (suppressed === 0) out += escapeText(text)
    },
    onclosetag(rawName) {
      const name = rawName.toLowerCase()
      if (blocked(name)) {
        if (!VOID_TAGS.has(name) && suppressed > 0) suppressed -= 1
        return
      }
      if (suppressed > 0 || !ALLOWED_TAGS.has(name) || VOID_TAGS.has(name)) return
      const index = stack.lastIndexOf(name)
      if (index < 0) return
      while (stack.length > index) out += `</${stack.pop() as string}>`
    },
    onprocessinginstruction() { /* declarations are never forwarded */ },
    oncomment() { /* comments are never forwarded */ },
  }
  const parser = new Parser(handler, { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true, recognizeSelfClosing: true })
  parser.end(html)
  while (stack.length > 0) out += `</${stack.pop() as string}>`
  void externalLinks
  return { html: out, remoteImagesBlocked }
}
