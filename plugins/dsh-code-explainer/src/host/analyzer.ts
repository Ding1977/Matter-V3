/**
 * Local structural analyzer: language detection, file classification, top-level
 * block extraction with 1-based line evidence, imports/exports, glossary first
 * occurrences, and the small import graph used by the guided tour.
 *
 * This module is deterministic and never guesses semantics from names: every
 * claim it produces is anchored to a parsed line range.
 */
import { createHash } from 'node:crypto'
import type {
  BlockKind,
  ExplainBadge,
  FileClassificationDto,
  FileKind,
  GlossaryHitDto,
  LineRange,
} from '../shared/remote-types.ts'
import { GLOSSARY_TERMS } from '../shared/glossary.ts'

export interface BlockReference {
  readonly targetId: string
  readonly name: string
  readonly line: number
}

export interface RawBlock {
  readonly id: string
  readonly kind: BlockKind
  readonly name: string
  readonly startLine: number
  readonly endLine: number
  readonly signature: string
  readonly exported: boolean
  readonly references: readonly BlockReference[]
}

export interface FileAnalysis {
  readonly path: string
  readonly language: string
  readonly totalLines: number
  readonly lines: readonly string[]
  readonly contentHash: string
  readonly classification: FileClassificationDto
  readonly blocks: readonly RawBlock[]
  readonly imports: readonly string[]
  readonly importNames: readonly string[]
  readonly exports: readonly string[]
  readonly glossary: readonly GlossaryHitDto[]
}

interface WorkingBlock {
  kind: BlockKind
  name: string
  startLine: number
  endLine: number
  signature: string
  exported: boolean
  references: BlockReference[]
}

const CODE_LANGUAGES = new Set([
  'typescript', 'tsx', 'javascript', 'jsx', 'python', 'rust', 'go', 'java', 'kotlin',
  'swift', 'c', 'cpp', 'csharp', 'ruby', 'php', 'shell', 'sql', 'vue', 'svelte',
  'graphql', 'protobuf',
])

const LANGUAGE_BY_EXT: Record<string, string> = {
  ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'tsx',
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'jsx',
  py: 'python', pyi: 'python', rs: 'rust', go: 'go', java: 'java', kt: 'kotlin', kts: 'kotlin',
  swift: 'swift', c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', cs: 'csharp',
  rb: 'ruby', php: 'php', sh: 'shell', bash: 'shell', zsh: 'shell', fish: 'shell', sql: 'sql',
  vue: 'vue', svelte: 'svelte', graphql: 'graphql', gql: 'graphql', proto: 'protobuf',
  json: 'json', jsonc: 'json', yaml: 'yaml', yml: 'yaml', toml: 'toml', ini: 'ini', conf: 'ini',
  md: 'markdown', markdown: 'markdown', mdx: 'markdown', txt: 'text', rst: 'markdown',
  css: 'css', scss: 'scss', less: 'less', html: 'html', htm: 'html', xml: 'xml', svg: 'xml',
  csv: 'csv', tsv: 'tsv', lock: 'text',
  png: 'binary', jpg: 'binary', jpeg: 'binary', gif: 'binary', webp: 'binary', ico: 'binary',
  pdf: 'binary', zip: 'binary', gz: 'binary', tar: 'binary', woff: 'binary', woff2: 'binary',
  ttf: 'binary', otf: 'binary', mp3: 'binary', mp4: 'binary', mov: 'binary', wasm: 'binary',
  dylib: 'binary', so: 'binary', dll: 'binary', exe: 'binary', bin: 'binary',
  snp: 'text', map: 'json',
}

const ENTRY_BASENAMES = /^(index|main|app|server|cli|entry|bin)$/i

const SKIP_DIRECTORIES = new Set([
  '.git', '.hg', '.svn', 'node_modules', '.pnpm-store', '.turbo', '.next', '.nuxt',
  'coverage', 'dist', 'build', 'out', 'target', '.cache', '.parcel-cache', '__pycache__',
  '.venv', 'venv', '.idea', '.vscode', '.DS_Store',
])

const BINARY_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'icns', 'pdf', 'zip', 'gz', 'tar', 'tgz',
  'woff', 'woff2', 'ttf', 'otf', 'eot', 'mp3', 'mp4', 'mov', 'avi', 'wasm', 'dylib', 'so',
  'dll', 'exe', 'bin', 'jar', 'class', 'o', 'a', 'db', 'sqlite', 'sqlite3', 'pyc', 'node',
])

export const SKIP_DIRECTORY_NAMES = SKIP_DIRECTORIES
export const BINARY_FILE_EXTENSIONS = BINARY_EXTENSIONS

function extensionOf(path: string): string {
  const base = path.replace(/\\/g, '/').split('/').pop() ?? ''
  const lower = base.toLowerCase()
  if (lower === 'dockerfile') return 'dockerfile'
  if (lower === 'makefile' || lower === 'gnumakefile') return 'makefile'
  if (lower.startsWith('.') && !lower.slice(1).includes('.')) return lower.slice(1)
  const dot = lower.lastIndexOf('.')
  return dot === -1 ? '' : lower.slice(dot + 1)
}

/** Detect a display language id from a path. */
export function detectLanguage(path: string): string {
  const base = path.replace(/\\/g, '/').split('/').pop()?.toLowerCase() ?? ''
  if (base === 'dockerfile') return 'dockerfile'
  if (base === 'makefile' || base === 'gnumakefile') return 'makefile'
  const ext = extensionOf(path)
  return LANGUAGE_BY_EXT[ext] ?? (ext === '' ? 'text' : ext)
}

export function isBinaryPath(path: string): boolean {
  return BINARY_EXTENSIONS.has(extensionOf(path))
}

export function isCodeLanguage(language: string): boolean {
  return CODE_LANGUAGES.has(language)
}

export function hashText(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function splitSourceLines(text: string): string[] {
  if (text === '') return []
  const normalized = text.replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n')
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  return lines
}

function indentOf(line: string): number {
  const match = /^[ \t]*/.exec(line)
  return match === null ? 0 : match[0].replace(/\t/g, '  ').length
}

function stripCodeLine(line: string, state: { blockComment: boolean }): string {
  let out = ''
  let i = 0
  let quote: '' | '"' | "'" | '`' = ''
  while (i < line.length) {
    const ch = line[i]!
    const next = line[i + 1]
    if (state.blockComment) {
      if (ch === '*' && next === '/') { state.blockComment = false; i += 2 } else { i += 1 }
      continue
    }
    if (quote !== '') {
      if (ch === '\\') { i += 2; continue }
      if (ch === quote) { quote = ''; out += ' ' }
      i += 1
      continue
    }
    if (ch === '/' && next === '/') break
    if (ch === '/' && next === '*') { state.blockComment = true; i += 2; continue }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; out += ' '; i += 1; continue }
    out += ch
    i += 1
  }
  return out
}

function decorateLines(lines: readonly string[]): { clean: string[]; commentOnly: boolean[] } {
  const state = { blockComment: false }
  const clean: string[] = []
  const commentOnly: boolean[] = []
  for (const line of lines) {
    const wasBlock = state.blockComment
    const stripped = stripCodeLine(line, state)
    clean.push(stripped)
    const trimmed = line.trim()
    commentOnly.push(trimmed === '' || trimmed.startsWith('//') || trimmed.startsWith('/*')
      || trimmed.startsWith('*') || trimmed.startsWith('*/') || trimmed.startsWith('#')
      || trimmed.startsWith('* ') || (wasBlock && stripped.trim() === ''))
  }
  return { clean, commentOnly }
}

function countChar(text: string, char: string): number {
  let count = 0
  for (const ch of text) if (ch === char) count += 1
  return count
}

function braceBlockEnd(clean: readonly string[], startIdx: number): number | null {
  let depth = 0
  let started = false
  for (let i = startIdx; i < clean.length; i += 1) {
    const line = clean[i]!
    for (const ch of line) {
      if (ch === '{') { depth += 1; started = true }
      else if (ch === '}') {
        depth -= 1
        if (started && depth <= 0) return i + 1
      }
    }
    if (started) continue
    // No opening brace yet: only continue onto the next line while this line
    // visibly continues an expression/parameter list, and never past a blank
    // line or a following declaration.
    if (i - startIdx >= 5) return null
    const trimmed = line.trimEnd()
    if (i > startIdx && (trimmed === '' || /^(?:export|function|const|let|var|class|interface|type|import)\b/.test(trimmed.trim()))) {
      return null
    }
    const last = trimmed.slice(-1)
    const continues = ['(', '[', ',', '=', '>', ':'].includes(last) || /^[)\s]*$/.test(trimmed)
    if (!continues) return null
  }
  return null
}

function statementEnd(clean: readonly string[], startIdx: number): number {
  let parens = 0
  let brackets = 0
  let braces = 0
  for (let i = startIdx; i < clean.length; i += 1) {
    const line = clean[i]!
    parens += countChar(line, '(') - countChar(line, ')')
    brackets += countChar(line, '[') - countChar(line, ']')
    braces += countChar(line, '{') - countChar(line, '}')
    const trimmed = line.trimEnd()
    const balanced = parens <= 0 && brackets <= 0 && braces <= 0
    const continues = /(?:[,.[\]=(+*/&|?:]|=>|-)$/.test(trimmed) || trimmed === ''
    if (balanced && !continues) return i + 1
    if (balanced && trimmed === '') return i
  }
  return clean.length
}

function indentBlockEnd(lines: readonly string[], startIdx: number): number {
  const baseIndent = indentOf(lines[startIdx] ?? '')
  let end = startIdx + 1
  for (let i = startIdx + 1; i < lines.length; i += 1) {
    const line = lines[i]!
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    if (indentOf(line) <= baseIndent) break
    end = i + 1
  }
  return end
}

function docStart(lines: readonly string[], declIdx: number, floor: number): number {
  let start = declIdx
  for (let i = declIdx - 1; i >= floor; i -= 1) {
    const trimmed = (lines[i] ?? '').trim()
    if (trimmed === '') break
    if (trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')
      || trimmed.startsWith('*/') || trimmed.startsWith('@') || trimmed.startsWith('#')) {
      start = i
      continue
    }
    break
  }
  return start
}

function commentName(line: string): string {
  const stripped = line.trim()
    .replace(/^\/\*\*?/, '')
    .replace(/^\*+\/?/, '')
    .replace(/^\*/, '')
    .replace(/^\/\/+/, '')
    .replace(/^#!?/, '')
    .replace(/^<!--/, '')
    .replace(/\*\/$/, '')
    .replace(/-->$/, '')
    .trim()
  return stripped.length > 60 ? `${stripped.slice(0, 57)}...` : stripped
}

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'block'
}

function signatureOf(line: string): string {
  const trimmed = line.trim()
  return trimmed.length > 140 ? `${trimmed.slice(0, 137)}...` : trimmed
}

function isImportLine(line: string, language: string): boolean {
  const trimmed = line.trim()
  if (language === 'python') return /^(import\s+\S|from\s+\S+\s+import\b)/.test(trimmed)
  if (language === 'c' || language === 'cpp') return /^#include\s+[<"]/.test(trimmed)
  return /^import\s+/.test(trimmed)
    || /^import\s*['"]/.test(trimmed)
    || /^(?:const|let|var)\s+[\w$\s{},*]+\s*=\s*(?:require\(|await\s+import\()/.test(trimmed)
    || /^export\s+.*\s+from\s+['"]/.test(trimmed)
}

function parseImportNames(line: string): string[] {
  const names: string[] = []
  const named = /\{([^}]*)\}/.exec(line)
  if (named?.[1] !== undefined) {
    for (const part of named[1].split(',')) {
      const cleaned = part.trim().replace(/\s+as\s+.*$/, '').trim()
      if (/^[A-Za-z_$][\w$]*$/.test(cleaned)) names.push(cleaned)
    }
  }
  const defaultImport = /^import\s+([A-Za-z_$][\w$]*)\b/.exec(line.trim())
  if (defaultImport?.[1] !== undefined && !/^from$/.test(defaultImport[1])) names.push(defaultImport[1])
  return names
}

function parseImportSpecifiers(line: string, language: string): string[] {
  const specs: string[] = []
  const trimmed = line.trim()
  if (language === 'python') {
    const from = /^from\s+([\w.]+)\s+import\b/.exec(trimmed)
    if (from?.[1] !== undefined) specs.push(from[1])
    const plain = /^import\s+([\w.]+)/.exec(trimmed)
    if (plain?.[1] !== undefined) specs.push(plain[1])
    return specs
  }
  for (const match of line.matchAll(/(?:from\s+|require\(\s*|import\(\s*|\bimport\s+)['"]([^'"]+)['"]/g)) {
    if (match[1] !== undefined) specs.push(match[1])
  }
  return specs
}

function parseExportNames(cleanLine: string): string[] {
  const names: string[] = []
  const direct = /^export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|class|const|let|var|interface|type|enum)\s+([A-Za-z_$][\w$]*)/.exec(cleanLine.trim())
  if (direct?.[1] !== undefined) names.push(direct[1])
  if (/^export\s+default\b/.test(cleanLine.trim())) names.push('default')
  const list = /^export\s*\{([^}]*)\}/.exec(cleanLine.trim())
  if (list?.[1] !== undefined) {
    for (const piece of list[1].split(',')) {
      const cleaned = piece.trim().split(/\s+as\s+/).pop()?.trim()
      if (cleaned !== undefined && /^[A-Za-z_$][\w$]*$/.test(cleaned)) names.push(cleaned)
    }
  }
  return names
}

const CONTROL_WORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'else', 'do', 'try', 'with', 'typeof'])

function buildBlocks(
  lines: readonly string[],
  clean: readonly string[],
  commentOnly: readonly boolean[],
  language: string,
): { blocks: RawBlock[]; imports: string[]; importNames: string[]; exports: string[] } {
  const total = lines.length
  const covered = new Set<number>()
  const work: WorkingBlock[] = []
  const imports: string[] = []
  const importNames = new Set<string>()
  const exports: string[] = []
  const isJsLike = ['typescript', 'tsx', 'javascript', 'jsx', 'vue', 'svelte'].includes(language)
  const isPython = language === 'python'

  const cover = (start: number, end: number): void => {
    for (let line = start; line <= end; line += 1) covered.add(line)
  }
  const push = (block: WorkingBlock): void => {
    const duplicate = work.some(existing => existing.kind === block.kind && existing.name === block.name
      && existing.startLine === block.startLine && existing.endLine === block.endLine)
    if (!duplicate) work.push(block)
  }

  // 1. Header comment at the very top.
  let cursor = 0
  if (lines[cursor]?.startsWith('#!')) cursor += 1
  const headerStart = cursor
  while (cursor < total) {
    const line = lines[cursor]!
    const trimmed = line.trim()
    if (trimmed === '') break
    if (commentOnly[cursor] === true || trimmed.startsWith('//') || trimmed.startsWith('/*')
      || trimmed.startsWith('*') || trimmed.startsWith('#') || trimmed.startsWith('<!--')) {
      cursor += 1
      continue
    }
    break
  }
  if (cursor > headerStart) {
    const firstText = lines.slice(headerStart, cursor).map(commentName).find(text => text !== '') ?? '文件顶部说明'
    push({
      kind: 'header', name: '文件顶部说明', startLine: 1, endLine: cursor,
      signature: signatureOf(lines[headerStart] ?? ''), exported: false, references: [],
    })
    cover(1, cursor)
    void firstText
  }

  // 2. Import groups.
  let i = 0
  while (i < total) {
    if (covered.has(i + 1) || commentOnly[i] === true || !isImportLine(lines[i]!, language)) { i += 1; continue }
    const start = i
    let end = i
    let depth = 0
    while (end < total) {
      const line = lines[end]!
      const trimmed = line.trim()
      if (trimmed === '') break
      if (end > start && depth <= 0 && !isImportLine(line, language)
        && !/^from\s+['"]/.test(trimmed) && !/^(?:}\s*)?from\s+['"]/.test(trimmed)) break
      if (end > start && !isImportLine(line, language) && depth <= 0
        && !/^(?:}\s*)?from\s+['"]/.test(trimmed) && !/^[}\])]/.test(trimmed)) break
      for (const spec of parseImportSpecifiers(line, language)) if (!imports.includes(spec)) imports.push(spec)
      for (const name of parseImportNames(line)) importNames.add(name)
      const cleanLine = clean[end] ?? ''
      depth += countChar(cleanLine, '{') + countChar(cleanLine, '(')
      depth -= countChar(cleanLine, '}') + countChar(cleanLine, ')')
      end += 1
    }
    push({
      kind: 'imports', name: '导入依赖', startLine: start + 1, endLine: end,
      signature: signatureOf(lines[start] ?? ''), exported: false, references: [],
    })
    cover(start + 1, end)
    i = end
  }

  // 3. Declarations.
  if (isJsLike) {
    const functionRe = /^(\s*)(export\s+)?(default\s+)?(async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/
    const arrowRe = /^(\s*)(export\s+)?(const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+?)?=\s*(async\s+)?(?:\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>|function\b)/
    const constRe = /^(\s*)(export\s+)?(const|let|var)\s+([A-Za-z_$][\w$]*)\s*/
    const classRe = /^(\s*)(export\s+)?(default\s+)?(abstract\s+)?class\s+([A-Za-z_$][\w$]*)/
    const interfaceRe = /^(\s*)(export\s+)?(interface|enum)\s+([A-Za-z_$][\w$]*)/
    const typeRe = /^(\s*)(export\s+)?type\s+([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*=/
    const exportDefaultRe = /^(\s*)export\s+default\b/
    const exportListRe = /^(\s*)export\s*\{([^}]*)\}/

    for (let idx = 0; idx < total; idx += 1) {
      if (commentOnly[idx] === true || covered.has(idx + 1)) continue
      const raw = lines[idx]!
      const trimmed = raw.trim()
      if (trimmed === '' || trimmed.startsWith('}') || trimmed.startsWith(')')) continue
      const indent = indentOf(raw)
      if (indent > 1) continue
      const cleaned = clean[idx] ?? ''
      let match: RegExpExecArray | null
      if ((match = functionRe.exec(raw)) !== null) {
        const name = match[5]!
        const exported = match[2] !== undefined || match[3] !== undefined
        const startLine = docStart(lines, idx, 0) + 1
        const braceEnd = braceBlockEnd(clean, idx)
        const endLine = braceEnd ?? statementEnd(clean, idx)
        push({ kind: 'function', name, startLine, endLine, signature: signatureOf(raw), exported, references: [] })
        cover(startLine, endLine)
        if (exported) { if (!exports.includes(name)) exports.push(name); if (match[3] !== undefined && !exports.includes('default')) exports.push('default') }
      } else if ((match = arrowRe.exec(raw)) !== null) {
        const name = match[4]!
        const exported = match[2] !== undefined
        const startLine = docStart(lines, idx, 0) + 1
        const braceEnd = braceBlockEnd(clean, idx)
        const endLine = braceEnd ?? statementEnd(clean, idx)
        push({ kind: 'function', name, startLine, endLine, signature: signatureOf(raw), exported, references: [] })
        cover(startLine, endLine)
        if (exported && !exports.includes(name)) exports.push(name)
      } else if ((match = classRe.exec(raw)) !== null) {
        const name = match[5]!
        const exported = match[2] !== undefined || match[3] !== undefined
        const startLine = docStart(lines, idx, 0) + 1
        const endLine = braceBlockEnd(clean, idx) ?? statementEnd(clean, idx)
        push({ kind: 'class', name, startLine, endLine, signature: signatureOf(raw), exported, references: [] })
        cover(startLine, endLine)
        if (exported) {
          if (!exports.includes(name)) exports.push(name)
          if (match[3] !== undefined && !exports.includes('default')) exports.push('default')
        }
        // Methods inside the class body, at deeper indentation.
        const methodRe = /^(\s+)((?:(?:public|private|protected|static|async|override|readonly|get|set)\s+)*)([A-Za-z_$][\w$]*)\s*\([^;{}]*\)\s*(?::[^{=]+)?\{/
        for (let j = idx + 1; j < Math.min(endLine, total); j += 1) {
          const mRaw = lines[j]!
          if (commentOnly[j] === true || indentOf(mRaw) <= indent) continue
          const mMatch = methodRe.exec(mRaw)
          if (mMatch === null) continue
          const methodName = mMatch[3]!
          if (CONTROL_WORDS.has(methodName)) continue
          const mEnd = braceBlockEnd(clean, j) ?? indentBlockEnd(lines, j)
          const mStart = docStart(lines, j, idx + 1) + 1
          push({
            kind: 'method', name: `${name}.${methodName}`, startLine: mStart, endLine: mEnd,
            signature: signatureOf(mRaw), exported: false, references: [],
          })
        }
        idx = Math.max(idx, endLine - 1)
      } else if ((match = interfaceRe.exec(raw)) !== null) {
        const name = match[4]!
        const exported = match[2] !== undefined
        const startLine = docStart(lines, idx, 0) + 1
        const endLine = braceBlockEnd(clean, idx) ?? statementEnd(clean, idx)
        push({ kind: 'type', name, startLine, endLine, signature: signatureOf(raw), exported, references: [] })
        cover(startLine, endLine)
        if (exported && !exports.includes(name)) exports.push(name)
      } else if ((match = typeRe.exec(raw)) !== null) {
        const name = match[3]!
        const exported = match[2] !== undefined
        const startLine = docStart(lines, idx, 0) + 1
        const endLine = braceBlockEnd(clean, idx) ?? statementEnd(clean, idx)
        push({ kind: 'type', name, startLine, endLine, signature: signatureOf(raw), exported, references: [] })
        cover(startLine, endLine)
        if (exported && !exports.includes(name)) exports.push(name)
      } else if ((match = exportListRe.exec(raw)) !== null) {
        for (const name of parseExportNames(cleaned)) if (!exports.includes(name)) exports.push(name)
        const startLine = docStart(lines, idx, 0) + 1
        push({ kind: 'export', name: '导出清单', startLine, endLine: idx + 1, signature: signatureOf(raw), exported: true, references: [] })
        cover(startLine, idx + 1)
      } else if (exportDefaultRe.test(raw)) {
        const startLine = docStart(lines, idx, 0) + 1
        const endLine = braceBlockEnd(clean, idx) ?? statementEnd(clean, idx)
        push({ kind: 'export', name: '默认导出', startLine, endLine, signature: signatureOf(raw), exported: true, references: [] })
        cover(startLine, endLine)
        if (!exports.includes('default')) exports.push('default')
      } else if ((match = constRe.exec(raw)) !== null) {
        const name = match[4]!
        const exported = match[2] !== undefined
        if (trimmed.startsWith('import ')) continue
        const startLine = docStart(lines, idx, 0) + 1
        const endLine = braceBlockEnd(clean, idx) ?? statementEnd(clean, idx)
        push({ kind: 'constant', name, startLine, endLine, signature: signatureOf(raw), exported, references: [] })
        cover(startLine, endLine)
        if (exported && !exports.includes(name)) exports.push(name)
        idx = Math.max(idx, endLine - 1)
      }
    }
  } else if (isPython) {
    for (let idx = 0; idx < total; idx += 1) {
      if (commentOnly[idx] === true || covered.has(idx + 1)) continue
      const raw = lines[idx]!
      const indent = indentOf(raw)
      const defMatch = /^(\s*)(async\s+)?def\s+([A-Za-z_][\w]*)\s*\(/.exec(raw)
      const classMatch = /^(\s*)class\s+([A-Za-z_][\w]*)/.exec(raw)
      if (defMatch !== null) {
        const name = defMatch[3]!
        let startIdx = idx
        if (idx > 0 && lines[idx - 1]!.trim().startsWith('@')) startIdx = docStart(lines, idx, 0)
        const endLine = indentBlockEnd(lines, idx)
        push({
          kind: 'python-function', name, startLine: startIdx + 1, endLine,
          signature: signatureOf(raw), exported: false, references: [],
        })
        cover(startIdx + 1, endLine)
        if (indent === 0 && !exports.includes(name)) exports.push(name)
        idx = Math.max(idx, endLine - 1)
      } else if (classMatch !== null) {
        const name = classMatch[2]!
        const endLine = indentBlockEnd(lines, idx)
        push({
          kind: 'python-class', name, startLine: idx + 1, endLine,
          signature: signatureOf(raw), exported: false, references: [],
        })
        cover(idx + 1, endLine)
        if (indent === 0 && !exports.includes(name)) exports.push(name)
        idx = Math.max(idx, endLine - 1)
      }
    }
  }

  // 4. Standalone comment blocks in uncovered ranges.
  i = 0
  while (i < total) {
    if (covered.has(i + 1) || (commentOnly[i] !== true) || (lines[i] ?? '').trim() === '') { i += 1; continue }
    const start = i
    let end = i
    while (end < total && commentOnly[end] === true && (lines[end] ?? '').trim() !== '') end += 1
    if (end > start && (end - start) >= 1) {
      const first = (lines[start] ?? '').trim()
      if (!first.startsWith('#!')) {
        const name = commentName(first) || '说明注释'
        push({
          kind: 'comment', name, startLine: start + 1, endLine: end,
          signature: signatureOf(lines[start] ?? ''), exported: false, references: [],
        })
      }
    }
    i = end
  }

  // 5. Remaining statements grouped by blank lines.
  i = 0
  while (i < total) {
    if (covered.has(i + 1) || (lines[i] ?? '').trim() === '') { i += 1; continue }
    const start = i
    let end = i
    while (end < total && !covered.has(end + 1) && (lines[end] ?? '').trim() !== '' && commentOnly[end] !== true) end += 1
    let last = end
    while (last > start && /^[)\]}]+[;,)]*$/.test((lines[last - 1] ?? '').trim())) last -= 1
    if (last > start) {
      const snippet = signatureOf(lines[start] ?? '')
      push({
        kind: 'section', name: `代码段（第 ${start + 1} 行起）`, startLine: start + 1, endLine: last,
        signature: snippet, exported: false, references: [],
      })
    }
    i = Math.max(end, i + 1)
  }

  const blocks = work.slice(0, 140)
  if (blocks.length === 0 && total > 0) {
    blocks.push({
      kind: 'section', name: '文件内容', startLine: 1, endLine: total,
      signature: signatureOf(lines[0] ?? ''), exported: false, references: [],
    })
  }
  blocks.sort((a, b) => a.startLine - b.startLine || b.endLine - a.endLine)

  // Attach deterministic ids and cross-block references.
  const idOf = new Map<WorkingBlock, string>()
  const seen = new Map<string, number>()
  for (const block of blocks) {
    const base = `b${block.startLine}-${block.endLine}-${block.kind}-${slug(block.name)}`
    const count = (seen.get(base) ?? 0) + 1
    seen.set(base, count)
    idOf.set(block, count === 1 ? base : `${base}-${count}`)
  }
  const candidates = blocks.map(block => ({
    block, id: idOf.get(block)!, short: block.name.includes('.') ? block.name.split('.').pop()! : block.name,
  }))
  for (const current of blocks) {
    const ownShort = current.name.includes('.') ? current.name.split('.').pop()! : current.name
    const body = lines.slice(current.startLine - 1, current.endLine)
    const refs: BlockReference[] = []
    for (const candidate of candidates) {
      if (candidate.block === current || candidate.short === ownShort || candidate.short.length < 3) continue
      if (candidate.id === idOf.get(current)) continue
      const escaped = candidate.short.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const pattern = new RegExp(`(?<![A-Za-z0-9_$])${escaped}(?![A-Za-z0-9_$])`)
      for (let offset = 0; offset < body.length; offset += 1) {
        const line = body[offset]!
        if (line.includes(`${candidate.short}`) && pattern.test(line)) {
          const lineNo = current.startLine + offset
          if (lineNo === candidate.block.startLine && offset <= 1 && current.kind !== 'class') continue
          refs.push({ targetId: candidate.id, name: candidate.short, line: lineNo })
          break
        }
      }
      if (refs.length >= 8) break
    }
    current.references = refs.sort((a, b) => a.line - b.line)
  }

  return {
    blocks: blocks.map(block => ({
      id: idOf.get(block)!, kind: block.kind, name: block.name, startLine: block.startLine,
      endLine: block.endLine, signature: block.signature, exported: block.exported,
      references: block.references,
    })),
    imports,
    importNames: [...importNames],
    exports,
  }
}

/** First-occurrence glossary hits for one source text. */
export function findGlossaryHits(lines: readonly string[]): GlossaryHitDto[] {
  const hits: GlossaryHitDto[] = []
  for (const term of GLOSSARY_TERMS) {
    const escaped = term.term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const pattern = new RegExp(`(?<![A-Za-z0-9_$])${escaped}(?![A-Za-z0-9_$])`, 'g')
    let firstLine = 0
    let count = 0
    for (let index = 0; index < lines.length; index += 1) {
      const matches = lines[index]!.match(pattern)
      if (matches === null) continue
      if (firstLine === 0) firstLine = index + 1
      count += matches.length
    }
    if (firstLine > 0) {
      hits.push({ term: term.term, zh: term.zh, explanation: term.explanation, line: firstLine, count })
    }
  }
  return hits.sort((a, b) => a.line - b.line || a.term.localeCompare(b.term)).slice(0, 30)
}

function classify(
  path: string,
  language: string,
  analysis: { totalLines: number; blocks: readonly RawBlock[]; exports: readonly string[]; imports: readonly string[] },
): FileClassificationDto {
  const normalized = path.replace(/\\/g, '/')
  const base = normalized.split('/').pop() ?? normalized
  const lowerBase = base.toLowerCase()
  const baseName = lowerBase.includes('.') ? lowerBase.slice(0, lowerBase.lastIndexOf('.')) : lowerBase
  const ext = extensionOf(path)
  const reasons: string[] = []
  const inDirectory = (name: string): boolean => new RegExp(`(?:^|/)${name}/`).test(normalized)
  const isTestName = /\.(test|spec)\.[^.]+$/i.test(lowerBase) || /^test_/.test(lowerBase)
  if (inDirectory('test') || inDirectory('tests') || inDirectory('__tests__') || isTestName) {
    reasons.push(inDirectory('test') || inDirectory('tests') || inDirectory('__tests__')
      ? '路径位于 test/tests/__tests__ 测试目录'
      : `文件名 ${base} 符合 *.test.* / *.spec.* 测试命名`)
    return { kind: 'test', role: '测试文件：用自动检查确认其他代码是否按预期工作', badges: ['peripheral'], reasons }
  }
  const configNames = /^(package\.json|package-lock\.json|tsconfig.*\.json|cordis\.patch\.yml|cordis\.yml|\.npmrc|\.gitignore|\.editorconfig|.*\.config\.[^.]+|.*\.env.*)$/i
  if (configNames.test(base) || ['yaml', 'yml', 'toml', 'ini'].includes(ext) || ext === 'conf' || base.startsWith('.')) {
    reasons.push(`文件名 ${base} 或后缀 .${ext} 属于配置类`)
    return { kind: 'config', role: '配置文件：不用改代码，用来调整程序行为', badges: ['peripheral'], reasons }
  }
  if (['css', 'scss', 'less'].includes(ext)) {
    reasons.push(`后缀 .${ext} 是样式文件`)
    return { kind: 'style', role: '样式文件：决定界面看起来的样子', badges: ['peripheral'], reasons }
  }
  if (['markdown', 'text'].includes(language) || ['md', 'markdown', 'txt', 'rst'].includes(ext)) {
    reasons.push(`后缀 .${ext} 是文字说明文档`)
    return { kind: 'doc', role: '说明文档：写给人看的文字说明', badges: ['peripheral'], reasons }
  }
  if (['json', 'csv', 'tsv', 'xml'].includes(language) && ext !== 'json') {
    reasons.push(`后缀 .${ext} 是结构化数据`)
    return { kind: 'data', role: '数据文件：存放结构化数据', badges: ['peripheral'], reasons }
  }
  if (ext === 'json') {
    reasons.push('后缀 .json 是结构化数据文件')
    return { kind: 'data', role: '数据文件：存放结构化数据', badges: ['peripheral'], reasons }
  }
  if (['binary', 'asset'].includes(language) || BINARY_EXTENSIONS.has(ext) || ['html', 'htm', 'svg', 'png', 'jpg'].includes(ext)) {
    reasons.push(`后缀 .${ext} 是静态资源/二进制文件`)
    return { kind: 'asset', role: '静态资源：图片、字体、页面等素材', badges: ['peripheral'], reasons }
  }
  if (/(?:^|\/)(?:dist|build|generated|out)\//.test(normalized) && !/(?:^|\/)src\//.test(normalized)) {
    reasons.push('路径位于 dist/build/generated/out 构建产物目录')
    return { kind: 'build', role: '构建产物：由工具自动生成，一般不用手改', badges: ['peripheral'], reasons }
  }
  if (!isCodeLanguage(language)) {
    reasons.push(`语言 ${language} 未识别为代码文件`)
    return { kind: 'unknown', role: '其他文本文件：未识别出结构', badges: ['peripheral'], reasons }
  }
  const codeBlocks = analysis.blocks.filter(block => ['function', 'class', 'method', 'python-function', 'python-class'].includes(block.kind))
  const typeBlocks = analysis.blocks.filter(block => block.kind === 'type')
  const isEntryName = ENTRY_BASENAMES.test(baseName)
  const hasEntrySignal = isEntryName && (analysis.exports.length > 0 || codeBlocks.length > 0 || /(?:^|\/)bin\//.test(normalized))
  if (hasEntrySignal) {
    reasons.push(`文件名 ${baseName} 常见于入口（index/main/app/server/cli）`)
    reasons.push(`第 ${analysis.blocks[0]?.startLine ?? 1} 行起有导出或主要定义（共 ${analysis.exports.length} 个导出）`)
    return {
      kind: 'entry',
      role: '入口文件：程序或插件从这里的导出/主函数开始启动',
      badges: ['entry', 'core'],
      reasons,
    }
  }
  if (codeBlocks.length > 0) {
    reasons.push(`解析到 ${codeBlocks.length} 个函数/类等主要部分（第 ${codeBlocks[0]!.startLine}–${codeBlocks[codeBlocks.length - 1]!.endLine} 行有定义）`)
    if (analysis.exports.length > 0) reasons.push(`导出：${analysis.exports.slice(0, 4).join('、')}`)
    return {
      kind: 'code',
      role: `核心代码文件：定义了 ${codeBlocks.length} 个函数/类，是功能实现的主体`,
      badges: ['core'],
      reasons,
    }
  }
  if (typeBlocks.length > 0 && analysis.totalLines <= 120) {
    reasons.push(`只解析到类型/接口定义（${typeBlocks.length} 个）`)
    return {
      kind: 'code',
      role: '类型约定文件：用清单描述数据应有哪些字段',
      badges: ['peripheral'],
      reasons,
    }
  }
  reasons.push('未解析到函数/类定义，内容较短或为辅助文本')
  return {
    kind: 'code',
    role: '辅助代码文件：包含少量常量、语句或注释',
    badges: ['peripheral'],
    reasons,
  }
}

/** Analyze one source text (never touches the filesystem). */
export function analyzeSource(path: string, text: string): FileAnalysis {
  const lines = splitSourceLines(text)
  const language = detectLanguage(path)
  const contentHash = hashText(text)
  const { clean, commentOnly } = decorateLines(lines)
  const parsed = buildBlocks(lines, clean, commentOnly, language)
  const classification = classify(path, language, {
    totalLines: lines.length, blocks: parsed.blocks, exports: parsed.exports, imports: parsed.imports,
  })
  return {
    path, language, totalLines: lines.length, lines, contentHash, classification,
    blocks: parsed.blocks, imports: parsed.imports, importNames: parsed.importNames,
    exports: parsed.exports, glossary: findGlossaryHits(lines),
  }
}

/** Lightweight classification without parsing content (used for non-code workspace files). */
export function classifyPath(path: string): FileClassificationDto {
  const language = detectLanguage(path)
  return classify(path, language, { totalLines: 0, blocks: [], exports: [], imports: [] })
}

export function isSkippedDirectory(name: string): boolean {
  return SKIP_DIRECTORIES.has(name) || name.startsWith('.')
}

export interface ResolvedImport {
  readonly spec: string
  readonly path: string
}

/** Resolve a relative import specifier to an existing local file under the same root. */
export function resolveLocalImport(fromPath: string, spec: string, existing: (candidate: string) => boolean): string | undefined {
  if (!spec.startsWith('.')) return undefined
  const base = fromPath.replace(/\\/g, '/').replace(/\/[^/]*$/, '')
  const joined = normalizePosixPath(`${base}/${spec}`)
  const candidates = [
    joined,
    `${joined}.ts`, `${joined}.tsx`, `${joined}.js`, `${joined}.jsx`, `${joined}.mjs`, `${joined}.cjs`,
    `${joined}/index.ts`, `${joined}/index.tsx`, `${joined}/index.js`, `${joined}/index.jsx`,
    `${joined}.py`, `${joined}/__init__.py`,
  ]
  return candidates.find(existing)
}

/** Normalize `.` and `..` segments of a POSIX path. */
export function normalizePosixPath(path: string): string {
  const segments = path.replace(/\\/g, '/').split('/')
  const out: string[] = []
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!
    if (segment === '' && index === 0) { out.push(''); continue }
    if (segment === '.' || segment === '') continue
    if (segment === '..') { if (out.length > 1) out.pop(); continue }
    out.push(segment)
  }
  return out.join('/') || '/'
}

/** Locate the tightest block covering a selected text occurrence (or a line range). */
export function locateSelection(analysis: FileAnalysis, selectedText: string): {
  startLine: number
  endLine: number
  block?: RawBlock
  occurrenceCount: number
} {
  const text = selectedText.replace(/\r\n?/g, '\n').trim()
  if (text === '') return { startLine: 1, endLine: 1, occurrenceCount: 0 }
  const haystack = analysis.lines.join('\n')
  const first = haystack.indexOf(text)
  if (first === -1) {
    // Tolerate whitespace-only selection differences: use the first non-empty line of theselection.
    const firstLineText = text.split('\n').map(line => line.trim()).find(line => line !== '') ?? text
    const lineIndex = analysis.lines.findIndex(line => line.includes(firstLineText))
    const line = lineIndex === -1 ? 1 : lineIndex + 1
    return { startLine: line, endLine: line, occurrenceCount: 0 }
  }
  let occurrenceCount = 0
  let cursor = 0
  while (cursor <= haystack.length) {
    const found = haystack.indexOf(text, cursor)
    if (found === -1) break
    occurrenceCount += 1
    cursor = found + Math.max(1, text.length)
  }
  const before = haystack.slice(0, first)
  const startLine = before.split('\n').length
  const endLine = startLine + text.split('\n').length - 1
  const covering = analysis.blocks.filter(block => block.startLine <= startLine && block.endLine >= endLine)
  covering.sort((a, b) => (a.endLine - a.startLine) - (b.endLine - b.startLine))
  return { startLine, endLine, ...(covering[0] === undefined ? {} : { block: covering[0] }), occurrenceCount }
}

/** Line range DTO helper. */
export function rangeOf(startLine: number, endLine: number): LineRange {
  return { startLine, endLine }
}

export function summarizeBadges(badges: readonly ExplainBadge[]): string {
  return badges.map(badge => badge === 'entry' ? '入口' : badge === 'core' ? '主干' : '边角').join(' / ')
}

export function fileKindLabel(kind: FileKind): string {
  switch (kind) {
    case 'entry': return '入口文件'
    case 'code': return '核心代码'
    case 'config': return '配置文件'
    case 'test': return '测试文件'
    case 'doc': return '说明文档'
    case 'style': return '样式文件'
    case 'data': return '数据文件'
    case 'asset': return '静态资源'
    case 'build': return '构建产物'
    default: return '其他文件'
  }
}
