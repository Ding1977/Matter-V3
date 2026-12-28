/**
 * Guided tour: 5–10 evidence-backed Chinese steps from the entry file through
 * its local imports and main blocks. Deterministic and read-only; every step
 * points at a concrete file and 1-based line range.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import type { TourDto, TourStepDto } from '../shared/remote-types.ts'
import {
  analyzeSource,
  isBinaryPath,
  isCodeLanguage,
  isSkippedDirectory,
  resolveLocalImport,
  type FileAnalysis,
  type RawBlock,
} from './analyzer.ts'
import { blockKindLabel, ruleBlockRole, ruleBlockWhenUsed } from './rules.ts'

export interface TourOptions {
  readonly maxSteps?: number
  readonly maxScanFiles?: number
  readonly now?: () => number
}

const ENTRY_NAME = /^(index|main|app|server|cli|entry|bin|__main__)\.[a-z0-9]+$/i
const CODE_EXTENSIONS = /\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts|py|go|rs|java|kt|swift|rb|php|vue|svelte)$/i
const TEST_OR_BUILD = /(?:^|\/)(?:test|tests|__tests__|fixtures|dist|build|lib|coverage|node_modules|out|target)(?:\/|$)|\.(?:test|spec)\.[^/]+$|\.d\.ts$/i

function walkCodeFiles(root: string, limit: number): string[] {
  const out: string[] = []
  const stack: Array<{ dir: string; depth: number }> = [{ dir: resolve(root), depth: 0 }]
  while (stack.length > 0 && out.length < limit) {
    const current = stack.pop()!
    let entries
    try {
      entries = readdirSync(current.dir, { withFileTypes: true })
    } catch {
      continue
    }
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      if (out.length >= limit) break
      if (entry.isSymbolicLink()) continue
      const absolute = join(current.dir, entry.name)
      if (entry.isDirectory()) {
        if (isSkippedDirectory(entry.name)) continue
        if (current.depth >= 7) continue
        stack.push({ dir: absolute, depth: current.depth + 1 })
      } else if (entry.isFile()) {
        if (!CODE_EXTENSIONS.test(entry.name) || isBinaryPath(entry.name)) continue
        if (TEST_OR_BUILD.test(absolute.replace(/\\/g, '/'))) continue
        try {
          if (statSync(absolute).size > 262_144) continue
        } catch {
          continue
        }
        out.push(absolute)
      }
    }
  }
  return out.sort()
}

function readAnalysis(path: string): FileAnalysis | undefined {
  try {
    const text = readFileSync(path, 'utf8')
    if (text.includes('\u0000')) return undefined
    return analyzeSource(path, text)
  } catch {
    return undefined
  }
}

function isEntryCandidate(path: string, analysis: FileAnalysis): boolean {
  const name = basename(path)
  if (!ENTRY_NAME.test(name)) return false
  if (analysis.classification.badges.includes('entry')) return true
  return analysis.exports.length > 0 || analysis.blocks.some(block => ['function', 'class', 'export'].includes(block.kind))
}

function entryScore(path: string, analysis: FileAnalysis): number {
  const segments = path.split('/').length
  const name = basename(path).toLowerCase()
  let score = 0
  if (/^index\./.test(name) || /^main\./.test(name)) score += 40
  if (/^app\./.test(name) || /^server\./.test(name) || /^cli\./.test(name)) score += 25
  score += Math.min(analysis.exports.length, 6) * 2
  score += analysis.blocks.filter(block => ['function', 'class'].includes(block.kind)).length
  if (analysis.classification.badges.includes('entry')) score += 20
  // Prefer shallow entry files and host/server roots; plugin client bundles are secondary.
  score -= segments * 2
  if (/\/(?:src\/)?host\/(?:index|main)\./.test(path)) score += 14
  if (/\/src\/(?:index|main)\./.test(path)) score += 8
  if (/\/client\//.test(path)) score -= 4
  return score
}

function mainBlockOf(analysis: FileAnalysis): RawBlock | undefined {
  const preferred = analysis.blocks.find(block => block.kind === 'function' && block.exported
    && ['apply', 'main', 'start', 'run', 'default', 'serve'].includes(block.name))
  if (preferred !== undefined) return preferred
  const exportedBlock = analysis.blocks.find(block => block.exported && ['function', 'class', 'export'].includes(block.kind))
  if (exportedBlock !== undefined) return exportedBlock
  return analysis.blocks.find(block => ['function', 'class', 'python-function', 'python-class'].includes(block.kind))
    ?? analysis.blocks.find(block => !['header', 'imports', 'comment'].includes(block.kind))
}

function codeBlocksOf(analysis: FileAnalysis): RawBlock[] {
  return analysis.blocks.filter(block => !['header', 'imports', 'comment'].includes(block.kind))
}

function makeStep(
  order: number,
  path: string,
  block: RawBlock,
  analysis: FileAnalysis,
  titlePrefix: string,
  kind: string,
  description?: string,
): TourStepDto {
  const role = ruleBlockRole(analysis, block).replace(/（依据：[^）]*）。?$/, '').trim()
  const when = ruleBlockWhenUsed(analysis, block).replace(/（依据：[^）]*）。?$/, '').trim()
  const sentence = description ?? `${titlePrefix}：${role}。${when.length > 0 ? `它通常在：${when}。` : ''}`
  return {
    order,
    title: `${titlePrefix}`,
    description: `${sentence}（依据：第 ${block.startLine}–${block.endLine} 行）`,
    path,
    startLine: block.startLine,
    endLine: block.endLine,
    evidence: `第 ${block.startLine}–${block.endLine} 行 · ${basename(path)}`,
    kind,
  }
}

/** Build a 5–10 step tour for a workspace root. */
export function buildTour(rootInput: string, options: TourOptions = {}): TourDto {
  const root = resolve(rootInput)
  const maxSteps = Math.max(5, Math.min(options.maxSteps ?? 10, 12))
  const maxScan = Math.max(20, Math.min(options.maxScanFiles ?? 400, 1000))
  const now = options.now ?? (() => Date.now())
  const files = walkCodeFiles(root, maxScan)
  const analyses = new Map<string, FileAnalysis>()
  for (const file of files) {
    const analysis = readAnalysis(file)
    if (analysis !== undefined) analyses.set(file, analysis)
  }
  const entries = [...analyses.entries()]
    .filter(([path, analysis]) => isEntryCandidate(path, analysis))
    .sort((left, right) => entryScore(right[0], right[1]) - entryScore(left[0], left[1])
      || left[0].localeCompare(right[0]))
  const steps: TourStepDto[] = []
  const seen = new Set<string>()
  const add = (path: string, block: RawBlock, analysis: FileAnalysis, prefix: string, kind: string, description?: string): boolean => {
    if (steps.length >= maxSteps) return false
    const key = `${path}#${block.startLine}-${block.endLine}`
    if (seen.has(key)) return false
    seen.add(key)
    steps.push(makeStep(steps.length + 1, path, block, analysis, prefix, kind, description))
    return true
  }

  let note: string | undefined
  if (entries.length > 0) {
    const [entryPath, entryAnalysis] = entries[0]!
    const main = mainBlockOf(entryAnalysis)
    if (main !== undefined) {
      add(entryPath, main, entryAnalysis, `第 1 步：从入口文件 ${basename(entryPath)} 进入`, 'entry',
        `入口文件 ${basename(entryPath)} 的${blockKindLabel(main.kind)}「${main.name}」：${ruleBlockRole(entryAnalysis, main).replace(/（依据：[^）]*）。?$/, '').trim()}。`);
    }
    const importKindRank = (kind: string): number => {
      if (['function', 'class', 'method', 'python-function', 'python-class'].includes(kind)) return 0
      if (['export', 'type'].includes(kind)) return 1
      if (kind === 'imports') return 2
      if (kind === 'section') return 3
      return 4
    }
    // Follow the entry's local imports first: one main block per imported module.
    const queue: string[] = [entryPath]
    const visited = new Set<string>([entryPath])
    const imported: Array<[string, FileAnalysis]> = []
    while (queue.length > 0 && steps.length < maxSteps) {
      const from = queue.shift()!
      const fromAnalysis = analyses.get(from)
      if (fromAnalysis === undefined) continue
      for (const spec of fromAnalysis.imports) {
        if (steps.length >= maxSteps) break
        const target = resolveLocalImport(from, spec, candidate => existsSync(candidate) || analyses.has(candidate))
        if (target === undefined || visited.has(target)) continue
        const targetAnalysis = analyses.get(target) ?? readAnalysis(target)
        if (targetAnalysis === undefined) continue
        visited.add(target)
        analyses.set(target, targetAnalysis)
        imported.push([target, targetAnalysis])
        const block = mainBlockOf(targetAnalysis)
        if (block !== undefined) {
          add(target, block, targetAnalysis, `跟着导入来到 ${basename(target)}：${blockKindLabel(block.kind)}「${block.name}」`, 'import')
        }
        queue.push(target)
      }
    }
    // Entry's other main blocks, in source order (functions before constants).
    const entryOthers = codeBlocksOf(entryAnalysis)
      .filter(block => !maybeSameBlock(main, block))
      .map((block, order) => ({ block, order, rank: importKindRank(block.kind) }))
      .sort((left, right) => left.rank - right.rank || left.order - right.order)
    for (const item of entryOthers) {
      if (steps.length >= maxSteps) break
      if (item.block.kind === 'section' && item.block.endLine - item.block.startLine > 40) continue
      if (steps.length >= 6 && item.rank >= 3) break
      add(entryPath, item.block, entryAnalysis, `入口文件里的${blockKindLabel(item.block.kind)}「${item.block.name}」`, 'entry-block')
    }
    // Additional blocks from imported modules until the tour has enough steps.
    for (const [target, targetAnalysis] of imported) {
      for (const extra of codeBlocksOf(targetAnalysis)) {
        if (steps.length >= maxSteps || steps.length >= 8) break
        if (extra.kind === 'imports' || extra.kind === 'section') continue
        add(target, extra, targetAnalysis, `${basename(target)} 的${blockKindLabel(extra.kind)}「${extra.name}」`, 'import-block')
      }
      if (steps.length >= maxSteps || steps.length >= 8) break
    }
    // Fill to at least 5 steps from any remaining parsed blocks (visited files included).
    if (steps.length < 5) {
      const remaining = [...analyses.entries()]
        .sort((left, right) => right[1].blocks.length - left[1].blocks.length
          || Number(visited.has(left[0])) - Number(visited.has(right[0]))
          || left[0].localeCompare(right[0]))
      for (const [path, analysis] of remaining) {
        for (const block of analysis.blocks) {
          if (steps.length >= 5) break
          if (['header', 'comment'].includes(block.kind)) continue
          add(path, block, analysis, `补充主文件 ${basename(path)}：${blockKindLabel(block.kind)}「${block.name}」`, 'related')
        }
        if (steps.length >= 5) break
      }
    }
  } else {
    // No conventional entry: rank files by export/definition count and cite it honestly.
    const ranked = [...analyses.entries()]
      .filter(([, analysis]) => analysis.classification.badges.includes('core') || analysis.exports.length > 0)
      .sort((left, right) => right[1].exports.length - left[1].exports.length
        || right[1].blocks.length - left[1].blocks.length
        || left[0].localeCompare(right[0]))
    note = '未识别到常规入口文件（index/main/app/server/cli）；以下按导出数量与代码量列出主要文件作为参考路线。'
    for (const [path, analysis] of ranked.slice(0, 8)) {
      const blocks = codeBlocksOf(analysis)
      const main = mainBlockOf(analysis)
      if (main !== undefined) {
        add(path, main, analysis, `主要文件 ${basename(path)}：${blockKindLabel(main.kind)}「${main.name}」`, 'fallback')
      }
      for (const block of blocks) {
        if (steps.length >= Math.max(5, Math.min(maxSteps, 8))) break
        if (maybeSameBlock(main, block)) continue
        add(path, block, analysis, `主要文件 ${basename(path)}：${blockKindLabel(block.kind)}「${block.name}」`, 'fallback')
      }
      if (steps.length >= Math.max(5, Math.min(maxSteps, 8))) break
    }
    if (steps.length < 5) {
      for (const [path, analysis] of analyses) {
        for (const block of codeBlocksOf(analysis)) {
          if (steps.length >= 5) break
          add(path, block, analysis, `文件 ${basename(path)}：${blockKindLabel(block.kind)}「${block.name}」`, 'fallback')
        }
        if (steps.length >= 5) break
      }
    }
  }

  if (analyses.size === 0) {
    note = '这个目录里没有扫描到可解析的代码文件（已跳过依赖、构建产物与测试目录）。'
  }
  return {
    root,
    title: steps.length > 0 ? `从这里开始逛一遍：共 ${steps.length} 步，跟着箭头看主流程` : '逛一遍路线',
    steps: steps.slice(0, maxSteps).map((step, index) => ({ ...step, order: index + 1 })),
    ...(note === undefined ? {} : { note }),
    generatedAt: now(),
  }
}

function maybeSameBlock(left: RawBlock | undefined, right: RawBlock): boolean {
  if (left === undefined) return false
  return left.id === right.id || (left.startLine === right.startLine && left.endLine === right.endLine)
}

export function isTourCodeFile(path: string): boolean {
  return CODE_EXTENSIONS.test(path) && !TEST_OR_BUILD.test(path)
}

export function isCodeAnalysis(analysis: FileAnalysis): boolean {
  return isCodeLanguage(analysis.language)
}
