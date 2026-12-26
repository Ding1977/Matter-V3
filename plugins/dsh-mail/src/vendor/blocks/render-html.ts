/**
 * Block tree to email HTML: a dependency-free pure renderer for the 28 Matter
 * block types. Email clients need table layout, inline styles and absolute
 * links, so the document uses a neutral light palette that does not change
 * with the host theme. HTML is always a render product; the block tree stays
 * the source of truth.
 *
 * @module @matter/blocks/render-html
 */

import type { Block, InlineNode, Mark, RichText } from "./spec.ts"

/** Colors accepted by the email renderer. All values are validated before output. */
export interface EmailTheme {
  /** Page background behind the centered container. */
  readonly pageBg: string
  /** 600px content surface. */
  readonly surfaceBg: string
  /** Body text. */
  readonly text: string
  /** Headings and strong labels. */
  readonly heading: string
  /** Secondary text such as captions and metadata. */
  readonly muted: string
  /** Links. */
  readonly link: string
  /** Borders, dividers and table rules. */
  readonly border: string
  /** Quote bar color. */
  readonly quoteBorder: string
  /** Quote text. */
  readonly quoteText: string
  /** Code block and inline code background. */
  readonly codeBg: string
  /** Code text. */
  readonly codeText: string
  /** Table header background. */
  readonly tableHeaderBg: string
  /** Callout backgrounds and accent bars, keyed by tone. */
  readonly calloutInfoBg: string
  readonly calloutInfoBorder: string
  readonly calloutWarnBg: string
  readonly calloutWarnBorder: string
  readonly calloutSuccessBg: string
  readonly calloutSuccessBorder: string
  readonly calloutErrorBg: string
  readonly calloutErrorBorder: string
}

/** Options for {@link renderEmailHtml}. */
export interface EmailRenderOptions {
  /** Document title; never inserted into the visible body. */
  readonly title?: string
  /** Partial palette override. Invalid color values fall back to the default. */
  readonly theme?: Partial<EmailTheme>
  /**
   * Resolve a relative URL to an absolute address. The result is still checked
   * against the protocol whitelist; without this callback relative links stay
   * as plain text.
   */
  readonly resolveUrl?: (url: string) => string | null | undefined
  /**
   * Render for a sand-boxed preview: network image sources stay blocked as
   * inert placeholders and a strict CSP meta is included. Outgoing mail keeps
   * the default (false) so recipients receive the original image URLs.
   */
  readonly preview?: boolean
}

/** Default neutral light palette used by outgoing mail. */
export const DEFAULT_EMAIL_THEME: Readonly<EmailTheme> = {
  pageBg: "#f3f4f6",
  surfaceBg: "#ffffff",
  text: "#1f2328",
  heading: "#111418",
  muted: "#6b7280",
  link: "#0969da",
  border: "#d0d7de",
  quoteBorder: "#b6bec8",
  quoteText: "#57606a",
  codeBg: "#f6f8fa",
  codeText: "#1f2328",
  tableHeaderBg: "#f6f8fa",
  calloutInfoBg: "#ddf4ff",
  calloutInfoBorder: "#54aeff",
  calloutWarnBg: "#fff8c5",
  calloutWarnBorder: "#d4a72c",
  calloutSuccessBg: "#dafbe1",
  calloutSuccessBorder: "#4ac26b",
  calloutErrorBg: "#ffebe9",
  calloutErrorBorder: "#ff8182",
}

/** Escape text and attribute values. All input strings go through this. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

/** Return a safe CSS color or null. Accepts #rgb, #rrggbb and rgb/hsl families. */
function sanitizeColor(value: unknown): string | null {
  if (typeof value !== "string") return null
  const text = value.trim()
  if (/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(text)) return text
  if (/^(?:rgb|rgba|hsl|hsla)\(\s*[0-9.,%+/ -]{1,48}\)$/i.test(text)) return text
  return null
}

/** Resolve a partial theme, ignoring invalid values key by key. */
function resolveTheme(partial: Partial<EmailTheme> | undefined): EmailTheme {
  if (partial === undefined) return { ...DEFAULT_EMAIL_THEME }
  const out: Record<string, string> = { ...DEFAULT_EMAIL_THEME }
  for (const key of Object.keys(DEFAULT_EMAIL_THEME) as Array<keyof EmailTheme>) {
    const color = sanitizeColor(partial[key])
    if (color !== null) out[key] = color
  }
  return out as unknown as EmailTheme
}

const FONT_STACK = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,'PingFang SC','Hiragino Sans GB','Microsoft YaHei',sans-serif"
const MONO_STACK = "ui-monospace,SFMono-Regular,'SF Mono',Menlo,Consolas,'Liberation Mono',monospace"

/** Protocol whitelist for links and images. */
function validateAbsoluteUrl(value: string, kind: "link" | "image"): string | null {
  const text = value.trim()
  if (text === "" || /[\u0000-\u001f\u007f]/.test(text)) return null
  const match = /^([a-zA-Z][a-zA-Z0-9+.-]*):(.*)$/s.exec(text)
  if (match === null) return null
  const scheme = (match[1] ?? "").toLowerCase()
  const rest = match[2] ?? ""
  if (kind === "link") {
    if (scheme === "http" || scheme === "https") {
      return /^\/\/[^\s/?#]+(?:[/?#][^\s]*)?$/.test(rest) ? `${scheme}:${rest}` : null
    }
    if (scheme === "mailto" || scheme === "tel") {
      return rest.trim() !== "" && !/\s/.test(rest) ? `${scheme}:${rest}` : null
    }
    return null
  }
  if (scheme === "http" || scheme === "https") {
    return /^\/\/[^\s/?#]+(?:[/?#][^\s]*)?$/.test(rest) ? `${scheme}:${rest}` : null
  }
  if (scheme === "cid") return rest.trim() !== "" && !/\s/.test(rest) ? `cid:${rest}` : null
  return null
}

/** Resolve and validate a link or image URL. Relative URLs require resolveUrl. */
function resolveUrl(raw: string, kind: "link" | "image", resolver?: (url: string) => string | null | undefined): string | null {
  const value = raw.trim()
  if (value === "" || /[\u0000-\u001f\u007f]/.test(value)) return null
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value)) return validateAbsoluteUrl(value, kind)
  if (resolver === undefined) return null
  let resolved: unknown
  try {
    resolved = resolver(value)
  } catch {
    return null
  }
  if (typeof resolved !== "string") return null
  return validateAbsoluteUrl(resolved, kind)
}

interface RenderContext {
  preview: boolean
  readonly theme: EmailTheme
  readonly resolve?: (url: string) => string | null | undefined
}

/** Wrap a text run with the safe inline marks it carries. */
function renderTextNode(text: string, marks: readonly Mark[], theme: EmailTheme): string {
  let html = escapeHtml(text)
  let color: string | null = null
  let code = false
  let strike = false
  let underline = false
  let italic = false
  let bold = false
  for (const mark of marks) {
    switch (mark.type) {
      case "bold": bold = true; break
      case "italic": italic = true; break
      case "underline": underline = true; break
      case "strike": strike = true; break
      case "code": code = true; break
      case "color": {
        const safe = sanitizeColor(mark.value)
        if (safe !== null) color = safe
        break
      }
    }
  }
  if (code) {
    html = `<code style="font-family:${MONO_STACK};font-size:0.92em;padding:1px 4px;border-radius:3px;background-color:${theme.codeBg};color:${theme.codeText};">${html}</code>`
  }
  if (color !== null) html = `<span style="color:${color};">${html}</span>`
  if (strike) html = `<s>${html}</s>`
  if (underline) html = `<u>${html}</u>`
  if (italic) html = `<em>${html}</em>`
  if (bold) html = `<strong>${html}</strong>`
  return html
}

/** Render one inline node, never allowing nested anchors or unsafe protocols. */
function renderInlineNode(node: InlineNode, ctx: RenderContext, allowLink: boolean): string {
  const theme = ctx.theme
  switch (node.type) {
    case "text":
      return renderTextNode(node.text, node.marks ?? [], theme)
    case "mention":
      return escapeHtml(`@${node.label}`)
    case "link": {
      const children = renderInline(node.children, ctx, false)
      if (!allowLink) return children
      const href = resolveUrl(node.href, "link", ctx.resolve)
      if (href === null) return children
      return `<a href="${escapeHtml(href)}" style="color:${theme.link};text-decoration:underline;">${children}</a>`
    }
    case "code":
      return `<code style="font-family:${MONO_STACK};font-size:0.92em;padding:1px 4px;border-radius:3px;background-color:${theme.codeBg};color:${theme.codeText};">${escapeHtml(node.text)}</code>`
    case "hardBreak":
      return "<br>"
  }
}

/** Render an inline run list. */
function renderInline(nodes: RichText, ctx: RenderContext, allowLink = true): string {
  return nodes.map(node => renderInlineNode(node, ctx, allowLink)).join("")
}

function paragraphStyle(theme: EmailTheme): string {
  return `margin:0 0 12px 0;color:${theme.text};`
}

function mutedStyle(theme: EmailTheme): string {
  return `margin:6px 0 0 0;color:${theme.muted};font-size:12px;line-height:1.5;`
}

/** Heading sizes in email-safe px units. */
function headingStyle(level: number, theme: EmailTheme): string {
  const sizes: Record<number, string> = { 1: "24px", 2: "20px", 3: "18px", 4: "16px", 5: "15px", 6: "14px" }
  const top: Record<number, string> = { 1: "8px", 2: "6px", 3: "4px", 4: "2px", 5: "2px", 6: "2px" }
  const size = sizes[level] ?? "16px"
  const marginTop = top[level] ?? "2px"
  return `margin:${marginTop} 0 10px 0;color:${theme.heading};font-size:${size};line-height:1.35;font-weight:600;`
}

/** Render a code-like block using pre-wrap so narrow clients never overflow. */
function renderCodeBlock(code: string, theme: EmailTheme, language?: string): string {
  const attr = language === undefined ? "" : ` data-language="${escapeHtml(language)}"`
  return `<pre style="margin:0 0 12px 0;padding:12px;border:1px solid ${theme.border};border-radius:4px;background-color:${theme.codeBg};color:${theme.codeText};font-family:${MONO_STACK};font-size:13px;line-height:1.55;white-space:pre-wrap;word-break:break-word;overflow-wrap:anywhere;text-align:left;"><code style="font-family:inherit;font-size:inherit;color:inherit;white-space:inherit;"${attr}>${escapeHtml(code)}</code></pre>`
}

/** Render a safe hyperlink when the URL passes the whitelist; otherwise plain text. */
function renderLinkOrText(label: string, url: string, ctx: RenderContext, extraStyle = ""): string {
  const escapedLabel = escapeHtml(label)
  const href = resolveUrl(url, "link", ctx.resolve)
  if (href === null) return `<span style="${extraStyle}color:${ctx.theme.text};">${escapedLabel}</span>`
  return `<a href="${escapeHtml(href)}" style="${extraStyle}color:${ctx.theme.link};text-decoration:underline;word-break:break-word;">${escapedLabel}</a>`
}

/** Render a link card for media, bookmarks and embeds. */
function renderLinkCard(label: string, url: string, ctx: RenderContext, note?: string): string {
  const theme = ctx.theme
  const noteHtml = note === undefined || note === "" ? "" : `<span style="color:${theme.muted};font-size:12px;"> · ${escapeHtml(note)}</span>`
  return `<div style="margin:0 0 12px 0;padding:10px 12px;border:1px solid ${theme.border};border-radius:4px;background-color:${theme.surfaceBg};line-height:1.5;">${renderLinkOrText(label, url, ctx)}${noteHtml}</div>`
}

/** Render a callout with tone-specific colors. */
function renderCallout(block: Extract<Block, { type: "callout" }>, ctx: RenderContext): string {
  const theme = ctx.theme
  const tone = block.tone ?? "info"
  const bg = tone === "warn" ? theme.calloutWarnBg
    : tone === "success" ? theme.calloutSuccessBg
      : tone === "error" ? theme.calloutErrorBg
        : theme.calloutInfoBg
  const border = tone === "warn" ? theme.calloutWarnBorder
    : tone === "success" ? theme.calloutSuccessBorder
      : tone === "error" ? theme.calloutErrorBorder
        : theme.calloutInfoBorder
  return `<div style="margin:0 0 12px 0;padding:10px 12px;border-left:4px solid ${border};border-radius:4px;background-color:${bg};color:${theme.text};"><p style="margin:0;color:${theme.text};">${renderInline(block.inline, ctx)}</p></div>`
}

/** Render a real table with escaped cells. */
function renderTable(rows: readonly (readonly string[])[], ctx: RenderContext): string {
  const theme = ctx.theme
  if (rows.length === 0) return ""
  const bodyRows = rows.map((row, rowIndex) => {
    const cellTag = rowIndex === 0 ? "th" : "td"
    const cellStyle = rowIndex === 0
      ? `padding:8px 10px;border:1px solid ${theme.border};background-color:${theme.tableHeaderBg};color:${theme.heading};font-weight:600;text-align:left;vertical-align:top;`
      : `padding:8px 10px;border:1px solid ${theme.border};color:${theme.text};text-align:left;vertical-align:top;`
    const cells = row.map(cell => `<${cellTag} style="${cellStyle}">${escapeHtml(cell)}</${cellTag}>`).join("")
    return `<tr>${cells}</tr>`
  }).join("")
  return `<table cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;margin:0 0 12px 0;font-size:14px;line-height:1.5;"><tbody>${bodyRows}</tbody></table>`
}

/** Render one block. Unknown future types degrade to escaped JSON text. */
function renderBlock(block: Block, ctx: RenderContext): string {
  const theme = ctx.theme
  switch (block.type) {
    case "paragraph":
      return `<p style="${paragraphStyle(theme)}">${renderInline(block.inline, ctx)}</p>`
    case "heading": {
      const level = Number.isFinite(block.level) ? Math.min(6, Math.max(1, Math.round(block.level))) : 1
      return `<h${level} style="${headingStyle(level, theme)}">${renderInline(block.inline, ctx)}</h${level}>`
    }
    case "bulletList":
      return `<ul style="margin:0 0 12px 0;padding-left:24px;color:${theme.text};line-height:1.6;">${block.items.map(item => `<li style="margin:0 0 4px 0;">${renderInline(item, ctx)}</li>`).join("")}</ul>`
    case "orderedList": {
      const start = block.start === undefined ? "" : ` start="${escapeHtml(String(block.start))}"`
      return `<ol${start} style="margin:0 0 12px 0;padding-left:26px;color:${theme.text};line-height:1.6;">${block.items.map(item => `<li style="margin:0 0 4px 0;">${renderInline(item, ctx)}</li>`).join("")}</ol>`
    }
    case "todo":
      return `<ul style="margin:0 0 12px 0;padding-left:0;list-style:none;color:${theme.text};line-height:1.6;"><li style="margin:0 0 4px 0;"><span style="display:inline-block;width:1.5em;color:${theme.muted};">${block.checked ? "☑" : "☐"}</span>${renderInline(block.inline, ctx)}</li></ul>`
    case "quote":
      return `<blockquote style="margin:0 0 12px 0;padding:2px 0 2px 12px;border-left:3px solid ${theme.quoteBorder};color:${theme.quoteText};">${renderInline(block.inline, ctx)}</blockquote>`
    case "divider":
      return `<hr style="margin:16px 0;border:0;border-top:1px solid ${theme.border};height:0;">`
    case "code":
      return renderCodeBlock(block.code, theme, block.language)
    case "image": {
      const caption = block.caption ?? ""
      const src = resolveUrl(block.url, "image", ctx.resolve)
      if (src === null) {
        const fallback = caption !== "" ? caption : "Image unavailable"
        return `<p style="${mutedStyle(theme)}text-align:center;">${escapeHtml(fallback)}</p>`
      }
      const remote = /^https?:/i.test(src)
      const img = ctx.preview && remote
        ? `<img alt="${escapeHtml(caption)}" data-dsh-mail-preview-blocked="image" data-dsh-mail-blocked-src="${escapeHtml(src)}" style="display:inline-block;max-width:100%;height:auto;border:0;outline:none;background-color:${theme.codeBg};min-height:24px;min-width:80px;">`
        : `<img src="${escapeHtml(src)}" alt="${escapeHtml(caption)}" style="display:inline-block;max-width:100%;height:auto;border:0;outline:none;">`
      const captionHtml = caption === "" ? "" : `<p style="${mutedStyle(theme)}text-align:center;">${escapeHtml(caption)}</p>`
      return `<div style="margin:0 0 12px 0;text-align:center;">${img}${captionHtml}</div>`
    }
    case "issueRef":
      return `<p style="${paragraphStyle(theme)}">${escapeHtml(`Issue ${block.ref}`)}</p>`
    case "docRef":
      return `<p style="${paragraphStyle(theme)}">${escapeHtml(`Document ${block.ref}`)}</p>`
    case "mermaid": {
      const pre = renderCodeBlock(block.code, theme, "mermaid")
      return block.caption === undefined ? pre : `${pre}<p style="${mutedStyle(theme)}">${escapeHtml(block.caption)}</p>`
    }
    case "callout":
      return renderCallout(block, ctx)
    case "table":
      return renderTable(block.rows, ctx)
    case "view":
      return `<p style="${paragraphStyle(theme)}">${escapeHtml(`View ${block.ref}`)}</p>`
    case "video":
      return renderLinkCard(block.caption !== undefined && block.caption !== "" ? block.caption : "Video", block.url, ctx)
    case "audio":
      return renderLinkCard(block.caption !== undefined && block.caption !== "" ? block.caption : "Audio", block.url, ctx)
    case "pdf": {
      const path = block.url.replace(/[?#].*$/, "")
      const label = path.split(/[\\/]/).filter(Boolean).pop() ?? ""
      return renderLinkCard(label === "" ? "PDF" : label, block.url, ctx, block.page === undefined ? undefined : `Page ${block.page}`)
    }
    case "bookmark":
      return renderLinkCard(block.caption !== undefined && block.caption !== "" ? block.caption : block.url, block.url, ctx)
    case "attachment":
      return `<p style="${paragraphStyle(theme)}">${escapeHtml(block.name)}${block.mime === undefined ? "" : ` <span style="color:${theme.muted};font-size:12px;">(${escapeHtml(block.mime)})</span>`}</p>`
    case "columns":
      return block.children.map(child => renderBlock(child, ctx)).join("")
    case "math":
      return renderCodeBlock(block.tex, theme, "math")
    case "toc":
      return `<p style="margin:0 0 12px 0;color:${theme.muted};">Table of contents</p>`
    case "breadcrumb":
      return `<p style="margin:0 0 12px 0;color:${theme.muted};">Breadcrumb</p>`
    case "syncedBlock":
      return block.children.map(child => renderBlock(child, ctx)).join("")
    case "template":
      return `<p style="${paragraphStyle(theme)}">${escapeHtml(`Template ${block.name?.trim() || block.ref}`)}</p>`
    case "embed":
      return renderLinkCard(block.url, block.url, ctx)
    case "toggle": {
      const title = block.title === "" ? "" : `<p style="margin:0 0 8px 0;color:${theme.heading};font-weight:600;">${escapeHtml(block.title)}</p>`
      return `<div style="margin:0 0 12px 0;">${title}${block.children.map(child => renderBlock(child, ctx)).join("")}</div>`
    }
    default: {
      let fallback: string
      try {
        fallback = JSON.stringify(block)
      } catch {
        fallback = "[Unsupported block]"
      }
      return `<p style="${paragraphStyle(theme)}">${escapeHtml(fallback ?? "[Unsupported block]")}</p>`
    }
  }
}

/**
 * Render a Matter block tree as a standalone email HTML document.
 * @param blocks - tree roots; empty input still produces a valid document shell.
 * @param options - title, controlled theme override and relative URL resolver.
 * @returns complete HTML with table layout, inline styles and no scripts/classes.
 */
export function renderEmailHtml(blocks: readonly Block[], options: EmailRenderOptions = {}): string {
  const theme = resolveTheme(options.theme)
  const preview = options.preview === true
  const ctx: RenderContext = {
    theme,
    preview,
    ...(options.resolveUrl === undefined ? {} : { resolve: options.resolveUrl }),
  }
  const body = blocks.map(block => renderBlock(block, ctx)).join("\n")
  const title = escapeHtml(options.title ?? "")
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${preview ? `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: cid:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">\n<meta name="referrer" content="no-referrer">\n` : ""}<title>${title}</title>
</head>
<body style="margin:0;padding:0;background-color:${theme.pageBg};-webkit-text-size-adjust:100%;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;background-color:${theme.pageBg};">
<tr>
<td align="center" style="padding:24px 12px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;border-collapse:collapse;background-color:${theme.surfaceBg};border-radius:8px;">
<tr>
<td style="padding:28px 32px;color:${theme.text};font-family:${FONT_STACK};font-size:15px;line-height:1.65;overflow-wrap:anywhere;">
${body}
</td>
</tr>
</table>
</td>
</tr>
</table>
</body>
</html>`
}
