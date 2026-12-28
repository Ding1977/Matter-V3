import type {
  ExplainerStatusDto,
  FileExplanationDto,
  FileSourceDto,
  SelectionExplanationDto,
  TourDto,
  WorkspaceMapDto,
} from '../src/shared/remote-types.ts'
import { analyzeSource } from '../src/host/analyzer.ts'
import { FALLBACK_MODEL, ruleBlockPartners, ruleBlockRole, ruleBlockWhenUsed, ruleSummary } from '../src/host/rules.ts'
import { ClientRuntime, type CodeExplainerRemoteApi } from '../src/client/runtime.ts'

export const FIXTURE_TEXT = `/**
 * 示例模块：演示解析。
 */
import { helper } from './helper'

export function greet(name: string): string {
  return helper(name)
}

export class Counter {
  value = 0
  increment(step: number): void {
    this.value += step
  }
}
`

export function makeCard(path = '/repo/src/greeter.ts', overrides: Partial<FileExplanationDto> = {}): FileExplanationDto {
  const analysis = analyzeSource(path, FIXTURE_TEXT)
  const blocks = analysis.blocks.slice(0, 8).map(block => ({
    id: block.id,
    kind: block.kind,
    name: block.name,
    startLine: block.startLine,
    endLine: block.endLine,
    signature: block.signature,
    evidence: { startLine: block.startLine, endLine: block.endLine },
    role: ruleBlockRole(analysis, block),
    whenUsed: ruleBlockWhenUsed(analysis, block),
    partners: ruleBlockPartners(analysis, block),
    classifiedBy: 'rule' as const,
  }))
  return {
    path,
    displayPath: path,
    language: analysis.language,
    totalLines: analysis.totalLines,
    contentHash: analysis.contentHash,
    generatedAt: 1000,
    fromCache: false,
    model: FALLBACK_MODEL,
    degradedReason: '未接模型：配置为 modelMode=off，使用基于结构规则的讲解。',
    classification: analysis.classification,
    summary: ruleSummary(analysis),
    blocks,
    glossary: analysis.glossary,
    imports: analysis.imports,
    exports: analysis.exports,
    ...overrides,
  }
}

export function makeSource(path = '/repo/src/greeter.ts'): FileSourceDto {
  const analysis = analyzeSource(path, FIXTURE_TEXT)
  return { path, text: FIXTURE_TEXT, totalLines: analysis.totalLines, contentHash: analysis.contentHash, language: 'typescript', truncated: false }
}

export function makeMap(root = '/repo'): WorkspaceMapDto {
  return {
    root,
    name: 'repo',
    role: '项目根目录「repo」：这个项目里的全部代码、配置和文档都装在这个文件夹里（共扫描到 3 个文件、1 个文件夹）',
    badges: ['entry', 'core'],
    generatedAt: 1000,
    stats: { files: 3, directories: 1, codeFiles: 2, truncated: false, skipped: ['node_modules'] },
    children: [
      {
        id: 'src',
        kind: 'directory',
        name: 'src',
        path: `${root}/src`,
        role: '源代码目录：程序的实现代码主要放在这里（含 2 个核心/入口文件、0 个子文件夹）',
        badges: ['entry', 'core'],
        children: [
          {
            id: 'src/index.ts',
            kind: 'file',
            name: 'index.ts',
            path: `${root}/src/index.ts`,
            role: '入口文件：程序或插件从这里的导出/主函数开始启动',
            badges: ['entry', 'core'],
            language: 'typescript',
            lines: 10,
            children: [
              {
                id: 'src/index.ts#section:greet',
                kind: 'section',
                name: 'greet',
                path: `${root}/src/index.ts`,
                role: '第 5–7 行 · 函数',
                badges: [],
                line: { startLine: 5, endLine: 7 },
                detail: 'export function greet(name: string): string {',
              },
            ],
          },
        ],
      },
    ],
  }
}

export function makeTour(root = '/repo'): TourDto {
  return {
    root,
    title: '从这里开始逛一遍：共 2 步，跟着箭头看主流程',
    generatedAt: 1000,
    steps: [
      {
        order: 1, title: '第 1 步：从入口文件 index.ts 进入',
        description: '入口文件 index.ts 的函数「apply」：入口函数。（依据：第 1–3 行）',
        path: `${root}/src/index.ts`, startLine: 1, endLine: 3, evidence: '第 1–3 行 · index.ts', kind: 'entry',
      },
      {
        order: 2, title: '跟着导入来到 helper.ts：函数「formatName」',
        description: 'formatName：把名字整理干净。（依据：第 2–4 行）',
        path: `${root}/src/helper.ts`, startLine: 2, endLine: 4, evidence: '第 2–4 行 · helper.ts', kind: 'import',
      },
    ],
  }
}

export function makeSelection(path = '/repo/src/greeter.ts'): SelectionExplanationDto {
  const card = makeCard(path)
  const block = card.blocks.find(item => item.name === 'greet')
  return {
    path,
    selectedText: 'return helper(name)',
    startLine: 7,
    endLine: 7,
    lineEvidence: { startLine: 7, endLine: 7 },
    role: block?.role ?? '函数',
    whenUsed: block?.whenUsed ?? '被调用时',
    partners: block?.partners ?? [],
    evidence: block?.evidence ?? { startLine: 6, endLine: 8 },
    classifiedBy: 'rule',
    ...(block === undefined ? {} : { block }),
    note: '选区落在「greet」的第 6–8 行范围内。',
  }
}

export function status(): ExplainerStatusDto {
  return {
    enabled: true, modelMode: 'off', useDshModel: true, gatewayUrl: 'http://127.0.0.1:4320/v1',
    gatewayModel: '', gatewayKeyConfigured: false, cacheDir: '/tmp/cache',
    maxFileBytes: 262144, analysisVersion: 1, promptVersion: 1, dshLlmAvailable: false,
  }
}

export interface FakeApiOverrides {
  readonly card?: FileExplanationDto
  readonly source?: FileSourceDto
  readonly map?: WorkspaceMapDto
  readonly tour?: TourDto
  readonly selection?: SelectionExplanationDto
  readonly failCard?: boolean
}

export function fakeApi(overrides: FakeApiOverrides = {}): CodeExplainerRemoteApi {
  const card = overrides.card ?? makeCard()
  const source = overrides.source ?? makeSource()
  const map = overrides.map ?? makeMap()
  const tour = overrides.tour ?? makeTour()
  const selection = overrides.selection ?? makeSelection()
  return {
    getFileCard: async () => overrides.failCard === true
      ? { ok: false, error: { code: 'code-explainer/not-found', message: 'missing file' } }
      : { ok: true, value: card },
    explainSelection: async () => ({ ok: true, value: selection }),
    getFileSource: async () => ({ ok: true, value: source }),
    getWorkspaceMap: async () => ({ ok: true, value: map }),
    getTour: async () => ({ ok: true, value: tour }),
    getGlossary: async () => ({ ok: true, value: { terms: [{ term: 'function', zh: '函数', explanation: '一段能重复使用的指令。' }] } }),
    getStatus: async () => ({ ok: true, value: status() }),
  }
}

export function readyRuntime(overrides: FakeApiOverrides = {}): ClientRuntime {
  const runtime = new ClientRuntime()
  runtime.attach(fakeApi(overrides))
  return runtime
}
