/**
 * Build the Chinese structure map: project → folders → files → main sections
 * inside each file. Every layer carries a plain-language role, and nodes carry
 * evidence-backed badges (entry / core / peripheral) plus 1-based line ranges.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, join, relative, resolve, sep } from 'node:path'
import type {
  ExplainBadge,
  FileClassificationDto,
  StructureNodeDto,
  WorkspaceMapDto,
} from '../shared/remote-types.ts'
import {
  analyzeSource,
  classifyPath,
  detectLanguage,
  isBinaryPath,
  isCodeLanguage,
  isSkippedDirectory,
  rangeOf,
} from './analyzer.ts'
import { blockKindLabel } from './rules.ts'

export interface WorkspaceMapOptions {
  readonly maxDepth?: number
  readonly maxFiles?: number
  readonly maxSectionsPerFile?: number
  readonly now?: () => number
}

const DIRECTORY_ROLES: Record<string, string> = {
  src: '源代码目录：程序的实现代码主要放在这里',
  source: '源代码目录：程序的实现代码主要放在这里',
  lib: '实现库目录：存放可供复用的公共代码',
  plugins: '插件目录：放着可以安装到宿主的各个插件',
  packages: '功能包目录：按模块拆分的各个子项目或库',
  apps: '应用目录：放着可直接运行的应用入口',
  docs: '文档目录：写给人看的说明与设计文档',
  doc: '文档目录：写给人看的说明与设计文档',
  document: '文档目录：写给人看的说明与设计文档',
  test: '测试目录：放自动检查代码是否按预期工作的用例',
  tests: '测试目录：放自动检查代码是否按预期工作的用例',
  __tests__: '测试目录：放自动检查代码是否按预期工作的用例',
  scripts: '脚本目录：放辅助或自动化执行的小工具',
  assets: '资源目录：放图片、字体等素材',
  public: '静态资源目录：放浏览器可直接访问的素材',
  static: '静态资源目录：放浏览器可直接访问的素材',
  images: '图片目录：放界面用到的图片素材',
  config: '配置目录：放调整程序行为的配置文件',
  configs: '配置目录：放调整程序行为的配置文件',
  data: '数据目录：放项目用到的数据文件',
  fixtures: '测试夹具目录：放测试用的固定样例数据',
  examples: '示例目录：放演示用法的小例子',
  example: '示例目录：放演示用法的小例子',
  shared: '共享目录：放多个模块都会用到的公共代码',
  common: '公共目录：放多个模块共用的小工具',
  utils: '工具目录：放通用的小帮手函数',
  util: '工具目录：放通用的小帮手函数',
  client: '客户端目录：负责用户界面和浏览器端逻辑',
  server: '服务端目录：负责后台接口和数据处理',
  host: '宿主侧目录：负责接入宿主程序的后端能力',
  types: '类型目录：放数据结构约定',
  i18n: '多语言目录：放界面文案的翻译文件',
  locale: '多语言目录：放界面文案的翻译文件',
}

function looksBinary(buffer: Buffer): boolean {
  const sample = buffer.subarray(0, Math.min(buffer.length, 1024))
  return sample.includes(0)
}

function safeRead(path: string, maxBytes: number): { text: string; truncated: boolean } | null {
  try {
    const stat = statSync(path)
    if (!stat.isFile() || stat.size > maxBytes * 8) return null
    const buffer = readFileSync(path)
    if (looksBinary(buffer)) return null
    const text = buffer.toString('utf8')
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      return { text: text.slice(0, maxBytes), truncated: true }
    }
    return { text, truncated: false }
  } catch {
    return null
  }
}

function directoryRole(name: string, children: readonly StructureNodeDto[], childDirCount: number): string {
  const key = name.toLowerCase()
  const base = DIRECTORY_ROLES[key]
  const codeFiles = children.filter(child => child.kind === 'file' && child.badges.some(badge => badge === 'core' || badge === 'entry')).length
  const dirs = children.filter(child => child.kind === 'directory').length
  if (base !== undefined) {
    return `${base}（含 ${codeFiles} 个核心/入口文件、${dirs} 个子文件夹）`
  }
  if (childDirCount > 0 && dirs === 0) return `文件夹「${name}」：里面装着若干文件`
  return `文件夹「${name}」：包含 ${codeFiles} 个代码/文件与 ${dirs} 个子文件夹`
}

function badgeOfChildren(children: readonly StructureNodeDto[]): ExplainBadge[] {
  const badges: ExplainBadge[] = []
  const hasEntry = children.some(child => child.badges.includes('entry') || (child.children ?? []).some(grand => grand.badges.includes('entry')))
  const hasCore = children.some(child => child.badges.includes('core') || (child.children ?? []).some(grand => grand.badges.includes('core')))
  if (hasEntry) badges.push('entry')
  if (hasCore) badges.push('core')
  if (badges.length === 0) badges.push('peripheral')
  return badges
}

interface WalkState {
  readonly root: string
  readonly maxDepth: number
  readonly maxFiles: number
  readonly maxSections: number
  files: number
  directories: number
  codeFiles: number
  truncated: boolean
  readonly skipped: Set<string>
}

function buildFileNode(absolutePath: string, displayPath: string, state: WalkState): StructureNodeDto | undefined {
  if (state.files >= state.maxFiles) { state.truncated = true; return undefined }
  const language = detectLanguage(absolutePath)
  if (isBinaryPath(absolutePath) || language === 'binary') return undefined
  const name = basename(absolutePath)
  if (name.endsWith('.lock') || name === 'package-lock.json' || name === 'pnpm-lock.yaml') return undefined
  state.files += 1
  let classification: FileClassificationDto = classifyPath(absolutePath)
  let lineCount: number | undefined
  let sections: StructureNodeDto[] = []
  const read = safeRead(absolutePath, 262_144)
  if (read !== null) {
    lineCount = read.truncated ? undefined : read.text === '' ? 0 : read.text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n').length
    if (isCodeLanguage(language) && !read.truncated && read.text !== '') {
      const analysis = analyzeSource(absolutePath, read.text)
      classification = analysis.classification
      if (analysis.classification.badges.includes('entry') || analysis.classification.badges.includes('core')) {
        state.codeFiles += 1
      }
      const priority = (kind: string): number => {
        if (['function', 'class', 'method', 'python-function', 'python-class'].includes(kind)) return 0
        if (['export', 'type'].includes(kind)) return 1
        if (kind === 'section') return 2
        return 3
      }
      const codeBlocks = analysis.blocks
        .filter(block => !['header', 'imports', 'comment'].includes(block.kind))
        .map((block, order) => ({ block, order, rank: priority(block.kind) }))
        .sort((left, right) => left.rank - right.rank || left.order - right.order)
        .slice(0, state.maxSections)
        .sort((left, right) => left.block.startLine - right.block.startLine)
        .map(entry => entry.block)
      sections = codeBlocks.map(block => ({
        id: `${displayPath}#section:${block.id}`,
        kind: 'section' as const,
        name: block.name,
        path: absolutePath,
        role: `第 ${block.startLine}–${block.endLine} 行 · ${blockKindLabel(block.kind)}`,
        badges: [] as ExplainBadge[],
        line: rangeOf(block.startLine, block.endLine),
        detail: block.signature,
      }))
    } else if (classification.kind === 'entry' || classification.kind === 'code') {
      state.codeFiles += 1
    }
  }
  const badges = [...classification.badges]
  return {
    id: displayPath,
    kind: 'file',
    name,
    path: absolutePath,
    role: classification.role,
    badges,
    language,
    ...(lineCount === undefined ? {} : { lines: lineCount }),
    ...(sections.length > 0 ? { children: sections } : {}),
  }
}

function walkDirectory(
  absoluteDir: string,
  displayDir: string,
  depth: number,
  state: WalkState,
): StructureNodeDto[] {
  let entries
  try {
    entries = readdirSync(absoluteDir, { withFileTypes: true })
  } catch {
    return []
  }
  entries.sort((left, right) => {
    const leftDir = left.isDirectory()
    const rightDir = right.isDirectory()
    if (leftDir !== rightDir) return leftDir ? -1 : 1
    return left.name.localeCompare(right.name)
  })
  const children: StructureNodeDto[] = []
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue
    const absolute = join(absoluteDir, entry.name)
    const display = displayDir === '' ? entry.name : `${displayDir}/${entry.name}`
    if (entry.isDirectory()) {
      if (isSkippedDirectory(entry.name)) { state.skipped.add(entry.name); continue }
      if (depth >= state.maxDepth) { state.truncated = true; state.skipped.add(`${entry.name}/（超过最大深度）`); continue }
      state.directories += 1
      const childNodes = walkDirectory(absolute, display, depth + 1, state)
      const role = directoryRole(entry.name, childNodes, childNodes.filter(child => child.kind === 'directory').length)
      children.push({
        id: display,
        kind: 'directory',
        name: entry.name,
        path: absolute,
        role,
        badges: badgeOfChildren(childNodes),
        children: childNodes,
      })
    } else if (entry.isFile()) {
      const fileNode = buildFileNode(absolute, display, state)
      if (fileNode !== undefined) children.push(fileNode)
    }
  }
  return children
}

/** Walk a workspace root and return its Chinese structure map (read-only). */
export function buildWorkspaceMap(rootInput: string, options: WorkspaceMapOptions = {}): WorkspaceMapDto {
  const root = resolve(rootInput)
  const maxDepth = Math.max(1, Math.min(options.maxDepth ?? 5, 12))
  const maxFiles = Math.max(1, Math.min(options.maxFiles ?? 180, 500))
  const maxSections = Math.max(0, Math.min(options.maxSectionsPerFile ?? 6, 12))
  const state: WalkState = {
    root, maxDepth, maxFiles, maxSections: maxSections,
    files: 0, directories: 0, codeFiles: 0, truncated: false, skipped: new Set(),
  }
  const children = walkDirectory(root, '', 0, state)
  const name = basename(root) || root
  const badges = badgeOfChildren(children)
  const skipped = [...state.skipped].slice(0, 12)
  return {
    root,
    name,
    role: `项目根目录「${name}」：这个项目里的全部代码、配置和文档都装在这个文件夹里（共扫描到 ${state.files} 个文件、${state.directories} 个文件夹）`,
    badges,
    children,
    stats: {
      files: state.files,
      directories: state.directories,
      codeFiles: state.codeFiles,
      truncated: state.truncated,
      skipped,
    },
    generatedAt: options.now === undefined ? Date.now() : options.now(),
  }
}

/** Relative POSIX path used by tests/tour helpers. */
export function relativePosix(root: string, absolute: string): string {
  const rel = relative(resolve(root), resolve(absolute))
  return rel.split(sep).join('/')
}
