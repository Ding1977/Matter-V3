import type { Root, RootContent } from 'mdast'
import { parseMarkdown, visitMarkdown } from './markdown.ts'

/** Escape text for HTML output. */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** Heading anchor derived from text. */
export function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-')
}

/** The first level-1 heading text in a document. */
export function firstHeading(tree: Root): string | null {
  const heading = tree.children.find(node => node.type === 'heading' && node.depth === 1)
  if (heading === undefined || heading.type !== 'heading') return null
  return plainText(heading)
}

/** Plain text of a node tree. */
export function plainText(node: RootContent | Root): string {
  let out = ''
  visitMarkdown(node, child => {
    if (child.type === 'text' || child.type === 'inlineCode') out += child.value
  })
  return out
}

/** Resolve a relative Markdown link to its docs source, or null when external or not Markdown. */
export function resolveDocLink(fromSource: string, url: string): { target: string; fragment: string } | null {
  if (/^[a-z]+:/i.test(url) || url.startsWith('#') || url.startsWith('/') || url.startsWith('mailto:')) return null
  const hash = url.indexOf('#')
  const fragment = hash === -1 ? '' : url.slice(hash)
  const path = hash === -1 ? url : url.slice(0, hash)
  if (!path.endsWith('.md')) return null
  const parts = [...fromSource.split('/').slice(0, -1), ...path.split('/')]
  const resolved: string[] = []
  for (const part of parts) {
    if (part === '' || part === '.') continue
    if (part === '..') resolved.pop()
    else resolved.push(part)
  }
  return { target: resolved.join('/'), fragment }
}

/** Value path for one docs source inside the generated site. */
export function outputPath(source: string): string {
  return source.replace(/^docs\//, '').replace(/\.md$/, '.html')
}

/** One generated page. */
export interface SitePage {
  source: string
  output: string
  title: string
  html: string
}

/** One docs source handed to the site builder. */
export interface SiteSource {
  source: string
  text: string
}

function renderInlineChildren(nodes: RootContent[], context: string): string {
  return nodes.map(node => renderInline(node, context)).join('')
}

function renderInline(node: RootContent, context: string): string {
  switch (node.type) {
    case 'text':
      return escapeHtml(node.value)
    case 'inlineCode':
      return `<code>${escapeHtml(node.value)}</code>`
    case 'emphasis':
      return `<em>${renderInlineChildren(node.children, context)}</em>`
    case 'strong':
      return `<strong>${renderInlineChildren(node.children, context)}</strong>`
    case 'delete':
      return `<del>${renderInlineChildren(node.children, context)}</del>`
    case 'break':
      return '<br>'
    case 'image':
      return `<img src="${escapeHtml(node.url)}" alt="${escapeHtml(node.alt ?? '')}">`
    case 'link': {
      const resolved = resolveDocLink(context, node.url)
      const href = resolved === null || !resolved.target.startsWith('docs/')
        ? node.url
        : `/docs/${resolved.target.replace(/^docs\//, '').replace(/\.md$/, '.html')}${resolved.fragment}`
      return `<a href="${escapeHtml(href)}">${renderInlineChildren(node.children, context)}</a>`
    }
    case 'html':
      return node.value
    default:
      return 'children' in node ? renderInlineChildren(node.children as RootContent[], context) : ''
  }
}

function renderBlock(node: RootContent, source: string, title: string, index = 0): string {
  switch (node.type) {
    case 'heading': {
      const anchor = slugify(plainText(node))
      const id = anchor === '' ? `${slugify(title)}-${index}` : anchor
      return `<h${node.depth} id="${escapeHtml(id)}">${renderInlineChildren(node.children, source)}</h${node.depth}>`
    }
    case 'paragraph':
      return `<p>${renderInlineChildren(node.children, source)}</p>`
    case 'code':
      return `<pre><code>${escapeHtml(node.value)}</code></pre>`
    case 'blockquote':
      return `<blockquote>${node.children.map(child => renderBlock(child, source, title)).join('\n')}</blockquote>`
    case 'list': {
      const tag = node.ordered === true ? 'ol' : 'ul'
      return `<${tag}>${node.children.map(child => renderBlock(child, source, title)).join('')}</${tag}>`
    }
    case 'listItem':
      return `<li>${node.children.map(child => renderBlock(child, source, title)).join('\n')}</li>`
    case 'thematicBreak':
      return '<hr>'
    case 'table':
      return `<table>${node.children.map(child => renderBlock(child, source, title)).join('')}</table>`
    case 'tableRow':
      return `<tr>${node.children.map(child => renderBlock(child, source, title)).join('')}</tr>`
    case 'tableCell':
      return `<td>${renderInlineChildren(node.children, source)}</td>`
    case 'html':
      return node.value
    case 'yaml':
    case 'definition':
      return ''
    default:
      return 'children' in node
        ? (node.children as RootContent[]).map((child, position) => renderBlock(child, source, title, position)).join('\n')
        : ''
  }
}

/** Render one docs page to a complete HTML document. */
export function renderPage(source: string, text: string): SitePage {
  const tree = parseMarkdown(text)
  const fallback = source.split('/').at(-1)?.replace(/\.md$/, '') ?? source
  const title = firstHeading(tree) ?? fallback
  const body = tree.children.map(node => renderBlock(node, source, title)).join('\n')
  const html = [
    '<!doctype html>',
    '<html lang="zh-CN">',
    '<head>',
    '<meta charset="utf-8">',
    `<title>${escapeHtml(title)}</title>`,
    '</head>',
    '<body>',
    '<nav><a href="/index.html">文档索引</a></nav>',
    '<main>',
    body,
    '</main>',
    '</body>',
    '</html>',
    '',
  ].join('\n')
  return { source, output: outputPath(source), title, html }
}

/** Render the site index that lists every page. */
export function renderIndex(pages: SitePage[]): string {
  const items = pages
    .map(page => `<li><a href="/docs/${escapeHtml(page.output)}">${escapeHtml(page.title)}</a></li>`)
    .join('\n')
  return [
    '<!doctype html>',
    '<html lang="zh-CN">',
    '<head><meta charset="utf-8"><title>文档索引</title></head>',
    '<body>',
    '<h1>文档索引</h1>',
    `<ul>${items}</ul>`,
    '</body>',
    '</html>',
    '',
  ].join('\n')
}

/** Build every page plus the index. */
export function buildSite(sources: SiteSource[]): { pages: SitePage[]; index: string } {
  const pages = sources.map(source => renderPage(source.source, source.text))
  return { pages, index: renderIndex(pages) }
}
