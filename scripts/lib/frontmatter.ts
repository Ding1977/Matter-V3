import { parse } from 'yaml'

/** Parsed YAML frontmatter and the remaining body. */
export interface Frontmatter {
  data: Record<string, unknown>
  body: string
  /** One-based line number where the body starts. */
  bodyStartLine: number
}

/** Parse a document's leading YAML frontmatter block. */
export function readFrontmatter(text: string): Frontmatter {
  if (!text.startsWith('---\n') && !text.startsWith('---\r\n')) {
    return { data: {}, body: text, bodyStartLine: 1 }
  }
  const lines = text.split(/\r?\n/)
  let end = -1
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index] === '---') {
      end = index
      break
    }
  }
  if (end === -1) return { data: {}, body: text, bodyStartLine: 1 }
  const yamlText = lines.slice(1, end).join('\n')
  const parsed = parse(yamlText)
  const data = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : {}
  return { data, body: lines.slice(end + 1).join('\n'), bodyStartLine: end + 2 }
}
