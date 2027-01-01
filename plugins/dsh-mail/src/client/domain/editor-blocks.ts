/**
 * Pure mapping between persisted mail blocks and the lightweight editor rows.
 *
 * The composer edits the A-tier prose subset: paragraph, heading, bullet list,
 * ordered list, todo, quote, divider, code and image. Inline formatting is
 * exchanged through a small deterministic Markdown-like syntax so the editor
 * needs no global vendor stylesheet or document side effects:
 *
 * - `**bold**`, `*italic*`, `__underline__`, `~~strike~~`, `` `code` ``
 * - `[label](https://example.test)` links, backslash escapes, newline breaks.
 *
 * Blocks outside that subset make `isEditableHostBlocks` false; the composer
 * then shows the read-only HTML preview instead of flattening the content.
 */
import type { Block, InlineNode, Mark, RichText } from '../../vendor/blocks/index.ts'

/** Host block types this lightweight editor can round-trip. */
export const EDITABLE_BLOCK_TYPES: ReadonlySet<string> = new Set([
  'paragraph', 'heading', 'bulletList', 'orderedList', 'todo', 'quote', 'divider', 'code', 'image',
])

/** Whether every block belongs to the editable prose subset. */
export function isEditableHostBlocks(blocks: readonly Block[]): boolean {
  return blocks.every(block => EDITABLE_BLOCK_TYPES.has(block.type))
}

/** One row edited by the composer. Inline fields use the compact syntax above. */
export type EditorBlock =
  | { readonly id: string; readonly rev: number; readonly type: 'paragraph'; readonly text: string }
  | { readonly id: string; readonly rev: number; readonly type: 'heading'; readonly level: number; readonly text: string }
  | { readonly id: string; readonly rev: number; readonly type: 'bulletList'; readonly items: readonly string[] }
  | { readonly id: string; readonly rev: number; readonly type: 'orderedList'; readonly start?: number; readonly items: readonly string[] }
  | { readonly id: string; readonly rev: number; readonly type: 'todo'; readonly checked: boolean; readonly text: string }
  | { readonly id: string; readonly rev: number; readonly type: 'quote'; readonly text: string }
  | { readonly id: string; readonly rev: number; readonly type: 'divider' }
  | { readonly id: string; readonly rev: number; readonly type: 'code'; readonly code: string; readonly language?: string }
  | { readonly id: string; readonly rev: number; readonly type: 'image'; readonly url: string; readonly caption?: string }

const ESCAPABLE = /[\\*_~`[\]]/

function escapeText(text: string): string {
  return text.replace(/[\\*_~`[\]]/g, char => `\\${char}`)
}

function applyMarks(text: string, marks: readonly Mark[]): string {
  let out = text
  for (const mark of marks) {
    switch (mark.type) {
      case 'code': out = `\`${out}\``; break
      case 'bold': out = `**${out}**`; break
      case 'italic': out = `*${out}*`; break
      case 'underline': out = `__${out}__`; break
      case 'strike': out = `~~${out}~~`; break
      case 'color': break // The lightweight editor does not expose color; text is preserved.
    }
  }
  return out
}

/** Serialize inline nodes to the compact editor syntax. */
export function inlineToText(nodes: readonly InlineNode[]): string {
  let out = ''
  for (const node of nodes) {
    switch (node.type) {
      case 'text': out += applyMarks(escapeText(node.text), node.marks ?? []); break
      case 'mention': out += `@${escapeText(node.label)}`; break
      case 'code': out += `\`${node.text.replace(/`/g, '\\`')}\``; break
      case 'hardBreak': out += '\n'; break
      case 'link':
        out += `[${inlineToText(node.children)}](${node.href.replace(/\)/g, '\\)')})`
        break
    }
  }
  return out
}

function textNode(text: string, marks: readonly Mark[]): InlineNode | null {
  if (text === '') return null
  return marks.length === 0 ? { type: 'text', text } : { type: 'text', text, marks }
}

function findClose(src: string, from: number, token: string): number {
  let index = from
  while (index < src.length) {
    if (src[index] === '\\') { index += 2; continue }
    if (src.startsWith(token, index)) return index
    index += 1
  }
  return -1
}

function parse(src: string, marks: readonly Mark[]): InlineNode[] {
  const out: InlineNode[] = []
  let buffer = ''
  const flush = (): void => {
    const node = textNode(buffer, marks)
    if (node) out.push(node)
    buffer = ''
  }
  let i = 0
  while (i < src.length) {
    const ch = src[i] ?? ''
    if (ch === '\\' && i + 1 < src.length && ESCAPABLE.test(src[i + 1] ?? '')) {
      buffer += src[i + 1] ?? ''
      i += 2
      continue
    }
    if (ch === '\n') {
      flush()
      out.push({ type: 'hardBreak' })
      i += 1
      continue
    }
    if (ch === '`') {
      const end = findClose(src, i + 1, '`')
      if (end > i + 1) {
        flush()
        out.push({ type: 'code', text: src.slice(i + 1, end).replace(/\\`/g, '`') })
        i = end + 1
        continue
      }
    }
    if (src.startsWith('**', i) || src.startsWith('__', i) || src.startsWith('~~', i)) {
      const token = src.slice(i, i + 2)
      const end = findClose(src, i + 2, token)
      if (end > i + 2) {
        flush()
        const mark: Mark = token === '**' ? { type: 'bold' } : token === '__' ? { type: 'underline' } : { type: 'strike' }
        out.push(...parse(src.slice(i + 2, end), [...marks, mark]))
        i = end + 2
        continue
      }
    }
    if (ch === '*' ) {
      const end = findClose(src, i + 1, '*')
      if (end > i + 1) {
        flush()
        out.push(...parse(src.slice(i + 1, end), [...marks, { type: 'italic' }]))
        i = end + 1
        continue
      }
    }
    if (ch === '[') {
      const closeLabel = findClose(src, i + 1, ']')
      if (closeLabel > i && src[closeLabel + 1] === '(') {
        let end = closeLabel + 2
        while (end < src.length && src[end] !== ')') { end += src[end] === '\\' ? 2 : 1 }
        if (src[end] === ')') {
          flush()
          const label = src.slice(i + 1, closeLabel)
          const href = src.slice(closeLabel + 2, end).replaceAll('\\)', ')')
          const children = parse(label, [])
          if (children.length > 0 && href !== '') out.push({ type: 'link', href, children })
          else out.push(...parse(label, marks))
          i = end + 1
          continue
        }
      }
    }
    buffer += ch
    i += 1
  }
  flush()
  return out
}

/** Parse editor syntax back into inline nodes preserving marks and links. */
export function textToInline(text: string): RichText {
  return parse(text, [])
}

function hostToEditor(block: Block): EditorBlock | undefined {
  switch (block.type) {
    case 'paragraph': return { id: block.id, rev: block.rev, type: 'paragraph', text: inlineToText(block.inline) }
    case 'heading': return { id: block.id, rev: block.rev, type: 'heading', level: block.level, text: inlineToText(block.inline) }
    case 'bulletList': return { id: block.id, rev: block.rev, type: 'bulletList', items: block.items.map(inlineToText) }
    case 'orderedList':
      return { id: block.id, rev: block.rev, type: 'orderedList', items: block.items.map(inlineToText), ...(block.start === undefined ? {} : { start: block.start }) }
    case 'todo': return { id: block.id, rev: block.rev, type: 'todo', checked: block.checked, text: inlineToText(block.inline) }
    case 'quote': return { id: block.id, rev: block.rev, type: 'quote', text: inlineToText(block.inline) }
    case 'divider': return { id: block.id, rev: block.rev, type: 'divider' }
    case 'code':
      return { id: block.id, rev: block.rev, type: 'code', code: block.code, ...(block.language === undefined ? {} : { language: block.language }) }
    case 'image':
      return { id: block.id, rev: block.rev, type: 'image', url: block.url, ...(block.caption === undefined ? {} : { caption: block.caption }) }
    default: return undefined
  }
}

/** Convert validated host blocks to editor rows. */
export function hostToEditorBlocks(blocks: readonly Block[]): EditorBlock[] {
  return blocks.map(block => {
    const row = hostToEditor(block)
    if (row === undefined) throw new Error(`Unsupported editor block type: ${block.type}`)
    return row
  })
}

function cleanLanguage(value: string | undefined): { language?: string } {
  const trimmed = value?.trim() ?? ''
  return trimmed === '' ? {} : { language: trimmed }
}

/**
 * Convert edited rows back to host blocks, bumping each block's rev and using
 * the same id for a block that was loaded and edited in place.
 */
export function editorBlocksToHost(rows: readonly EditorBlock[], previous: readonly Block[]): Block[] {
  const previousById = new Map(previous.map(block => [block.id, block]))
  const usedIds = new Set<string>()
  let generated = 0
  const identity = (raw: string): { readonly id: string; readonly rev: number } => {
    const original = raw.trim()
    let id = original
    if (id === '' || usedIds.has(id)) {
      do {
        generated += 1
        id = `block-${Date.now().toString(36)}-${generated}`
      } while (usedIds.has(id) || previousById.has(id))
    }
    usedIds.add(id)
    return { id, rev: (previousById.get(original)?.rev ?? 0) + 1 }
  }
  return rows.map((row): Block => {
    const { id, rev } = identity(row.id)
    switch (row.type) {
      case 'paragraph': return { id, rev, type: 'paragraph', inline: textToInline(row.text) }
      case 'heading': return { id, rev, type: 'heading', level: Math.min(6, Math.max(1, Math.round(row.level))), inline: textToInline(row.text) }
      case 'bulletList': return { id, rev, type: 'bulletList', items: row.items.map(textToInline) }
      case 'orderedList':
        return { id, rev, type: 'orderedList', items: row.items.map(textToInline), ...(row.start === undefined ? {} : { start: Math.max(1, Math.round(row.start)) }) }
      case 'todo': return { id, rev, type: 'todo', checked: row.checked, inline: textToInline(row.text) }
      case 'quote': return { id, rev, type: 'quote', inline: textToInline(row.text) }
      case 'divider': return { id, rev, type: 'divider' }
      case 'code': return { id, rev, type: 'code', code: row.code, ...cleanLanguage(row.language) }
      case 'image': return { id, rev, type: 'image', url: row.url, ...(row.caption === undefined || row.caption === '' ? {} : { caption: row.caption }) }
    }
  })
}

function plainTextOf(row: EditorBlock): string {
  switch (row.type) {
    case 'paragraph':
    case 'heading':
    case 'quote':
    case 'todo':
      return row.text
    case 'bulletList':
    case 'orderedList':
      return row.items.join('\n')
    case 'code':
      return row.code
    case 'image':
      return row.caption && row.url ? `${row.caption}\n${row.url}` : (row.caption || row.url)
    case 'divider':
      return ''
  }
}

function listItemsOf(row: EditorBlock): string[] {
  if (row.type === 'bulletList' || row.type === 'orderedList') {
    return row.items.length > 0 ? [...row.items] : ['']
  }
  const text = plainTextOf(row)
  return text === '' ? [''] : text.split('\n')
}

function codeTextOf(row: EditorBlock): string {
  return row.type === 'code' ? row.code : plainTextOf(row)
}

/** Recover an image URL from text produced by `plainTextOf(image)`: `caption\nurl` or `url`. */
function imageFieldsOf(text: string): { url: string; caption: string } {
  const lines = text.split('\n')
  const candidate = lines.at(-1)?.trim() ?? ''
  if (/^https?:\/\/\S+$/i.test(candidate)) {
    return { url: candidate, caption: lines.slice(0, -1).join('\n') }
  }
  return { url: '', caption: text }
}

/**
 * Retarget one editor row without discarding what the user typed.
 *
 * Text-bearing blocks (paragraph, heading, quote, todo), lists and code migrate
 * their content in both directions. Image keeps the previous text as its caption
 * instead of clearing it, and a content-bearing row is never replaced by an
 * empty divider: incompatible targets keep the original row.
 * @param current - row being changed.
 * @param type - requested block type.
 * @returns one replacement row, or the original row when the change would lose content.
 */
export function retargetEditorBlock(current: EditorBlock, type: EditorBlock['type']): EditorBlock {
  if (current.type === type) return current
  const base = { id: current.id, rev: current.rev }
  const text = plainTextOf(current)
  switch (type) {
    case 'paragraph': return { ...base, type: 'paragraph', text }
    case 'heading': return { ...base, type: 'heading', level: 1, text }
    case 'quote': return { ...base, type: 'quote', text }
    case 'todo': return { ...base, type: 'todo', checked: false, text }
    case 'bulletList': return { ...base, type: 'bulletList', items: listItemsOf(current) }
    case 'orderedList': return { ...base, type: 'orderedList', start: 1, items: listItemsOf(current) }
    case 'code': return { ...base, type: 'code', code: codeTextOf(current) }
    case 'image':
      if (text === '') return { ...base, type: 'image', url: '', caption: '' }
      return { ...base, type: 'image', ...imageFieldsOf(text) }
    case 'divider':
      return text === '' ? { ...base, type: 'divider' } : current
  }
}
