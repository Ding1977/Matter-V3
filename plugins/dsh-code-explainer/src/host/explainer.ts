/**
 * Host engine for the code explainer. Pure orchestration over the local
 * analyzer, rule fallback, model providers and disk cache. Read-only: nothing
 * here writes to source files, and the only persisted artifacts are cached
 * explanation JSON entries.
 */
import { readFileSync, statSync } from 'node:fs'
import { basename, isAbsolute, resolve } from 'node:path'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { dshPath } from '@deepseek-ai/dsh-home-paths'
import {
  EXPLAINER_ANALYSIS_VERSION,
  EXPLAINER_ERROR_CODES,
  EXPLAINER_PROMPT_VERSION,
  type BlockExplanationDto,
  type ExplainerStatusDto,
  type ExplainSelectionRequest,
  type FileExplanationDto,
  type FileSourceDto,
  type GetFileCardRequest,
  type GetFileSourceRequest,
  type GetTourRequest,
  type GetWorkspaceMapRequest,
  type GlossaryListDto,
  type ModelInfoDto,
  type SelectionExplanationDto,
  type TourDto,
  type WorkspaceMapDto,
} from '../shared/remote-types.ts'
import { glossaryList } from '../shared/glossary.ts'
import { analyzeSource, detectLanguage, locateSelection, rangeOf, type FileAnalysis } from './analyzer.ts'
import { cacheKeyFor, ExplanationCache, type CachedExplanation } from './cache.ts'
import type { Config } from './config.ts'
import {
  buildModelPrompt,
  completeDsh,
  completeGateway,
  gatewayCredentials,
  ModelUnavailableError,
  parseModelExplanation,
  probeDshRoute,
  probeGatewayRoute,
  type LlmServiceAccess,
  type ModelRoute,
  type ParsedModelExplanation,
} from './model.ts'
import {
  FALLBACK_MODEL,
  ruleBlockPartners,
  ruleBlockRole,
  ruleBlockWhenUsed,
  ruleSummary,
} from './rules.ts'
import { buildTour } from './tour.ts'
import { buildWorkspaceMap } from './workspace-map.ts'

export interface ExplainerEngineDeps {
  readonly config: Config
  readonly llmAccess: () => LlmServiceAccess
  readonly fetchImpl?: typeof fetch
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly now?: () => number
  readonly cache?: ExplanationCache
  readonly log?: (message: string) => void
}

const RULES_IDENTITY = 'rules:rule-explainer-v1'

function invalid(field: string, reason: string): RemoteError {
  return new RemoteError(EXPLAINER_ERROR_CODES.invalid, `invalid ${field}: ${reason}`, { field, reason })
}

function mapFsError(error: unknown, path: string): RemoteError {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  if (code === 'ENOENT' || code === 'ENOTDIR') {
    return new RemoteError(EXPLAINER_ERROR_CODES.notFound, `file or directory not found: ${path}`, { path })
  }
  if (code === 'EACCES' || code === 'EPERM') {
    return new RemoteError(EXPLAINER_ERROR_CODES.forbidden, `permission denied: ${path}`, { reason: 'fs-permission' })
  }
  if (code === 'EISDIR') {
    return new RemoteError(EXPLAINER_ERROR_CODES.unsupported, `path is a directory: ${path}`, { path, reason: 'directory' })
  }
  return new RemoteError(EXPLAINER_ERROR_CODES.unavailable, `cannot read path: ${path}`, { reason: code ?? 'fs-error' })
}

function validateAbsolutePath(input: unknown): string {
  if (typeof input !== 'string' || input.length === 0 || input.length > 4096 || input.includes('\u0000')) {
    throw invalid('path', 'must be a non-empty absolute path')
  }
  if (!isAbsolute(input)) throw invalid('path', 'must be an absolute path')
  return resolve(input)
}

function clipText(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

function isBinaryBuffer(buffer: Buffer): boolean {
  return buffer.subarray(0, Math.min(buffer.length, 1024)).includes(0)
}

function lineCountOf(text: string): number {
  if (text === '') return 0
  return text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n').length
}

function splitPartnerText(value: string): string[] {
  const pieces = value.split(/[、；;\n]+/).map(part => part.trim()).filter(part => part !== '')
  return pieces.length > 0 ? pieces.slice(0, 8) : []
}

export class ExplainerEngine {
  readonly config: Config
  readonly cacheDir: string
  readonly cache: ExplanationCache
  private readonly llmAccess: () => LlmServiceAccess
  private readonly fetchImpl: typeof fetch
  private readonly env: Readonly<Record<string, string | undefined>>
  private readonly now: () => number
  private readonly log: (message: string) => void

  constructor(deps: ExplainerEngineDeps) {
    this.config = deps.config
    this.cacheDir = deps.config.cacheDir.trim() === ''
      ? dshPath({ category: 'cache' }, 'dsh-code-explainer')
      : deps.config.cacheDir.trim()
    this.cache = deps.cache ?? new ExplanationCache(this.cacheDir)
    this.llmAccess = deps.llmAccess
    this.fetchImpl = deps.fetchImpl ?? ((input, init) => fetch(input, init))
    this.env = deps.env ?? process.env
    this.now = deps.now ?? (() => Date.now())
    this.log = deps.log ?? (() => {})
  }

  private keyFor(contentHash: string, modelIdentity: string): string {
    return cacheKeyFor({
      contentHash, modelIdentity,
      promptVersion: EXPLAINER_PROMPT_VERSION,
      analysisVersion: EXPLAINER_ANALYSIS_VERSION,
    })
  }

  private cached(contentHash: string, modelIdentity: string, path: string): FileExplanationDto | undefined {
    const entry = this.cache.read(this.keyFor(contentHash, modelIdentity))
    if (entry === undefined) return undefined
    if (entry.path !== path || entry.contentHash !== contentHash || entry.modelIdentity !== modelIdentity) return undefined
    return { ...entry.dto, fromCache: true }
  }

  private writeCached(contentHash: string, modelIdentity: string, dto: FileExplanationDto): void {
    const entry: CachedExplanation = {
      version: 1,
      contentHash,
      modelIdentity,
      path: dto.path,
      dto: { ...dto, fromCache: false },
    }
    this.cache.write(this.keyFor(contentHash, modelIdentity), entry)
  }

  private readForExplanation(pathInput: string): { path: string; text: string } {
    const path = validateAbsolutePath(pathInput)
    let stat
    try { stat = statSync(path) } catch (error) { throw mapFsError(error, path) }
    if (stat.isDirectory()) {
      throw new RemoteError(EXPLAINER_ERROR_CODES.unsupported, `path is a directory: ${path}`, { path, reason: 'directory' })
    }
    if (!stat.isFile()) {
      throw new RemoteError(EXPLAINER_ERROR_CODES.unsupported, `path is not a regular file: ${path}`, { path, reason: 'not-file' })
    }
    if (stat.size > this.config.maxFileBytes) {
      throw new RemoteError(EXPLAINER_ERROR_CODES.tooLarge, `file exceeds ${this.config.maxFileBytes} bytes`, {
        path, limit: this.config.maxFileBytes,
      })
    }
    let buffer: Buffer
    try { buffer = readFileSync(path) } catch (error) { throw mapFsError(error, path) }
    if (isBinaryBuffer(buffer)) {
      throw new RemoteError(EXPLAINER_ERROR_CODES.unsupported, 'binary file', { path, reason: 'binary' })
    }
    return { path, text: buffer.toString('utf8') }
  }

  private ruleBlocks(analysis: FileAnalysis): BlockExplanationDto[] {
    return analysis.blocks.slice(0, this.config.maxBlocksPerFile).map(block => ({
      id: block.id,
      kind: block.kind,
      name: block.name,
      startLine: block.startLine,
      endLine: block.endLine,
      signature: block.signature,
      evidence: rangeOf(block.startLine, block.endLine),
      role: ruleBlockRole(analysis, block),
      whenUsed: ruleBlockWhenUsed(analysis, block),
      partners: ruleBlockPartners(analysis, block),
      classifiedBy: 'rule',
    }))
  }

  private applyModel(
    analysis: FileAnalysis,
    parsed: ParsedModelExplanation,
    model: ModelInfoDto,
  ): { summary: FileExplanationDto['summary']; blocks: BlockExplanationDto[] } {
    const blocks = this.ruleBlocks(analysis).map(block => {
      const override = parsed.blocks[block.id]
      if (override === undefined) return block
      return {
        ...block,
        ...(override.role === undefined ? {} : { role: override.role }),
        ...(override.whenUsed === undefined ? {} : { whenUsed: override.whenUsed }),
        ...(override.partners === undefined ? {} : { partners: splitPartnerText(override.partners) }),
        classifiedBy: 'model' as const,
      }
    })
    return {
      summary: {
        oneLiner: parsed.oneLiner,
        analogy: parsed.analogy,
        detail: parsed.detail,
      },
      blocks,
    }
  }

  private fallbackDto(
    analysis: FileAnalysis,
    degradedReason: string,
  ): FileExplanationDto {
    const summary = ruleSummary(analysis)
    return {
      path: analysis.path,
      displayPath: analysis.path,
      language: analysis.language,
      totalLines: analysis.totalLines,
      contentHash: analysis.contentHash,
      generatedAt: this.now(),
      fromCache: false,
      model: FALLBACK_MODEL,
      degradedReason,
      classification: analysis.classification,
      summary,
      blocks: this.ruleBlocks(analysis),
      glossary: analysis.glossary,
      imports: analysis.imports,
      exports: analysis.exports,
    }
  }

  private modelDto(
    analysis: FileAnalysis,
    model: ModelInfoDto,
    merged: { summary: FileExplanationDto['summary']; blocks: BlockExplanationDto[] },
  ): FileExplanationDto {
    return {
      path: analysis.path,
      displayPath: analysis.path,
      language: analysis.language,
      totalLines: analysis.totalLines,
      contentHash: analysis.contentHash,
      generatedAt: this.now(),
      fromCache: false,
      model,
      classification: analysis.classification,
      summary: merged.summary,
      blocks: merged.blocks,
      glossary: analysis.glossary,
      imports: analysis.imports,
      exports: analysis.exports,
    }
  }

  private async generateFromRoute(
    analysis: FileAnalysis,
    route: ModelRoute,
    timeoutMs: number,
  ): Promise<{ text: string }> {
    const request = buildModelPrompt(analysis)
    if (route.channel === 'dsh-llm') {
      const access = this.llmAccess()
      return await completeDsh(access, route, { system: request.system, prompt: request.prompt, timeoutMs })
    }
    return await completeGateway(route, { system: request.system, prompt: request.prompt, timeoutMs }, this.fetchImpl)
  }

  /** Explain one file (Chinese file card + block cards + glossary hits). Cached by content hash + model identity. */
  async explainFile(request: GetFileCardRequest): Promise<FileExplanationDto> {
    if (typeof request !== 'object' || request === null) throw invalid('request', 'must be an object')
    const { path, text } = this.readForExplanation(request.path)
    const analysis = analyzeSource(path, text)
    const validIds = new Set(analysis.blocks.map(block => block.id))
    const reasons: string[] = []

    if (this.config.modelMode === 'off') {
      const hit = this.cached(analysis.contentHash, RULES_IDENTITY, path)
      if (hit !== undefined) return hit
      const dto = this.fallbackDto(analysis, '未接模型：配置为 modelMode=off，使用基于结构规则的讲解。')
      this.writeCached(analysis.contentHash, RULES_IDENTITY, dto)
      return dto
    }

    let dshRoute: Extract<ModelRoute, { channel: 'dsh-llm' }> | undefined
    if (this.config.useDshModel) {
      try {
        dshRoute = (await probeDshRoute(this.llmAccess())) as Extract<ModelRoute, { channel: 'dsh-llm' }>
      } catch (error) {
        reasons.push(`dsh:${error instanceof ModelUnavailableError ? error.reason : 'unavailable'}`)
      }
    } else {
      reasons.push('dsh:disabled')
    }
    if (dshRoute !== undefined) {
      const hit = this.cached(analysis.contentHash, dshRoute.identity, path)
      if (hit !== undefined) return hit
      try {
        const result = await this.generateFromRoute(analysis, dshRoute, this.config.dshModelTimeoutMs)
        const parsed = parseModelExplanation(result.text, validIds)
        if (parsed === undefined) {
          reasons.push('dsh:invalid-json')
        } else {
          const merged = this.applyModel(analysis, parsed, dshRoute.modelInfo)
          const dto = this.modelDto(analysis, dshRoute.modelInfo, merged)
          this.writeCached(analysis.contentHash, dshRoute.identity, dto)
          return dto
        }
      } catch (error) {
        reasons.push(`dsh:${error instanceof ModelUnavailableError ? error.reason : 'call-failed'}`)
      }
    }

    let gatewayRoute: Extract<ModelRoute, { channel: 'gateway' }> | undefined
    try {
      gatewayRoute = (await probeGatewayRoute(this.config, this.env, this.fetchImpl)) as Extract<ModelRoute, { channel: 'gateway' }>
    } catch (error) {
      reasons.push(`gateway:${error instanceof ModelUnavailableError ? error.reason : 'unavailable'}`)
    }
    if (gatewayRoute !== undefined) {
      const hit = this.cached(analysis.contentHash, gatewayRoute.identity, path)
      if (hit !== undefined) return hit
      try {
        const result = await this.generateFromRoute(analysis, gatewayRoute, this.config.gatewayTimeoutMs)
        const parsed = parseModelExplanation(result.text, validIds)
        if (parsed === undefined) {
          reasons.push('gateway:invalid-json')
        } else {
          const merged = this.applyModel(analysis, parsed, gatewayRoute.modelInfo)
          const dto = this.modelDto(analysis, gatewayRoute.modelInfo, merged)
          this.writeCached(analysis.contentHash, gatewayRoute.identity, dto)
          return dto
        }
      } catch (error) {
        reasons.push(`gateway:${error instanceof ModelUnavailableError ? error.reason : 'call-failed'}`)
      }
    }

    const fallbackHit = this.cached(analysis.contentHash, RULES_IDENTITY, path)
    if (fallbackHit !== undefined) return fallbackHit
    const degradedReason = `未接模型：${reasons.join('；') || '没有可用模型'}；已降级为基于结构规则的讲解。`
    const dto = this.fallbackDto(analysis, degradedReason)
    this.writeCached(analysis.contentHash, RULES_IDENTITY, dto)
    this.log(`code-explainer fallback for ${basename(path)} (${reasons.join('; ')})`)
    return dto
  }

  /** Explain a selected piece of source text, mapping it to the tightest parsed block. */
  async explainSelection(request: ExplainSelectionRequest): Promise<SelectionExplanationDto> {
    if (typeof request !== 'object' || request === null) throw invalid('request', 'must be an object')
    if (typeof request.selectedText !== 'string' || request.selectedText.trim().length === 0) {
      throw invalid('selectedText', 'must be a non-empty string')
    }
    if (request.selectedText.length > 4000) throw invalid('selectedText', 'too long')
    const { path, text } = this.readForExplanation(request.path)
    const analysis = analyzeSource(path, text)
    const fileCard = await this.explainFile({ path })
    const selected = request.selectedText
    const location = locateSelection(analysis, selected)
    const clipped = clipText(selected.trim(), 240)
    const selectedLines = selected.split('\n').map(line => line.trim()).filter(line => line !== '')
    const candidateLine = analysis.lines[location.startLine - 1] ?? ''
    const locatedByEvidence = location.occurrenceCount > 0
      || selectedLines.some(line => candidateLine.includes(line))
    const covering = !locatedByEvidence
      ? undefined
      : location.block === undefined
        ? fileCard.blocks.find(block => block.startLine <= location.startLine && block.endLine >= location.endLine)
        : fileCard.blocks.find(block => block.id === location.block!.id)
          ?? fileCard.blocks.find(block => block.startLine <= location.startLine && block.endLine >= location.endLine)
    const base = {
      path,
      selectedText: clipped,
      startLine: location.startLine,
      endLine: location.endLine,
      lineEvidence: rangeOf(location.startLine, location.endLine),
    }
    if (covering !== undefined) {
      const notes: string[] = []
      if (location.occurrenceCount > 1) notes.push(`选中的文字在文件里出现 ${location.occurrenceCount} 次，这里定位到第 ${location.startLine} 行。`)
      if (location.occurrenceCount === 0) notes.push('选中文字与文件内容有空白差异，按首行相近文字定位。')
      notes.push(`选区落在「${covering.name}」的第 ${covering.startLine}–${covering.endLine} 行范围内。`)
      return {
        ...base,
        role: covering.role,
        whenUsed: covering.whenUsed,
        partners: covering.partners,
        evidence: covering.evidence,
        classifiedBy: covering.classifiedBy,
        block: covering,
        note: notes.join(' '),
      }
    }
    const fallbackRole = `你选中的是第 ${location.startLine}–${location.endLine} 行的一段代码；它没有完整落在解析出的某个函数或段落块里。`
    const fallbackWhen = `它位于已解析段落之间或跨越了多个段落；可点击段落清单查看相邻部分（依据：第 ${location.startLine}–${location.endLine} 行）。`
    return {
      ...base,
      role: fallbackRole,
      whenUsed: fallbackWhen,
      partners: [],
      evidence: rangeOf(location.startLine, location.endLine),
      classifiedBy: 'rule',
      note: location.occurrenceCount === 0
        ? '选中文字与文件内容不完全一致（可能有空白/换行差异），按首行重新定位。'
        : undefined,
    }
  }

  /** Read a source file for the explainer panel's built-in read-only preview. */
  getFileSource(request: GetFileSourceRequest): FileSourceDto {
    if (typeof request !== 'object' || request === null) throw invalid('request', 'must be an object')
    const path = validateAbsolutePath(request.path)
    let stat
    try { stat = statSync(path) } catch (error) { throw mapFsError(error, path) }
    if (stat.isDirectory()) {
      throw new RemoteError(EXPLAINER_ERROR_CODES.unsupported, `path is a directory: ${path}`, { path, reason: 'directory' })
    }
    if (!stat.isFile()) {
      throw new RemoteError(EXPLAINER_ERROR_CODES.unsupported, `path is not a regular file: ${path}`, { path, reason: 'not-file' })
    }
    const requested = typeof request.maxBytes === 'number' && Number.isFinite(request.maxBytes)
      ? Math.max(1024, Math.min(Math.trunc(request.maxBytes), this.config.maxFileBytes))
      : this.config.maxFileBytes
    let buffer: Buffer
    try { buffer = readFileSync(path) } catch (error) { throw mapFsError(error, path) }
    if (isBinaryBuffer(buffer)) {
      throw new RemoteError(EXPLAINER_ERROR_CODES.unsupported, 'binary file', { path, reason: 'binary' })
    }
    const fullSize = buffer.length
    const truncated = fullSize > requested
    const used = truncated ? buffer.subarray(0, requested) : buffer
    const text = used.toString('utf8')
    return {
      path,
      text,
      totalLines: lineCountOf(text),
      contentHash: analyzeSource(path, text).contentHash,
      language: detectLanguageForSource(path),
      truncated,
    }
  }

  /** Chinese structure map for a workspace root. */
  getWorkspaceMap(request: GetWorkspaceMapRequest): WorkspaceMapDto {
    if (typeof request !== 'object' || request === null) throw invalid('request', 'must be an object')
    const root = validateAbsolutePath(request.root)
    try {
      const stat = statSync(root)
      if (!stat.isDirectory()) {
        throw new RemoteError(EXPLAINER_ERROR_CODES.unsupported, `root is not a directory: ${root}`, { path: root, reason: 'not-directory' })
      }
    } catch (error) {
      if (error instanceof RemoteError) throw error
      throw mapFsError(error, root)
    }
    try {
      return buildWorkspaceMap(root, {
        maxFiles: typeof request.maxFiles === 'number' && Number.isFinite(request.maxFiles)
          ? Math.max(10, Math.min(Math.trunc(request.maxFiles), this.config.maxWorkspaceFiles))
          : this.config.maxWorkspaceFiles,
        maxDepth: typeof request.maxDepth === 'number' && Number.isFinite(request.maxDepth) ? Math.trunc(request.maxDepth) : undefined,
        now: this.now,
      })
    } catch (error) {
      if (error instanceof RemoteError) throw error
      throw mapFsError(error, root)
    }
  }

  /** 5–10 step guided tour from the entry file. */
  getTour(request: GetTourRequest): TourDto {
    if (typeof request !== 'object' || request === null) throw invalid('request', 'must be an object')
    const root = validateAbsolutePath(request.root)
    try {
      const stat = statSync(root)
      if (!stat.isDirectory()) {
        throw new RemoteError(EXPLAINER_ERROR_CODES.unsupported, `root is not a directory: ${root}`, { path: root, reason: 'not-directory' })
      }
    } catch (error) {
      if (error instanceof RemoteError) throw error
      throw mapFsError(error, root)
    }
    try {
      return buildTour(root, {
        maxSteps: typeof request.maxSteps === 'number' && Number.isFinite(request.maxSteps)
          ? Math.max(5, Math.min(Math.trunc(request.maxSteps), 10))
          : 10,
        now: this.now,
      })
    } catch (error) {
      if (error instanceof RemoteError) throw error
      throw mapFsError(error, root)
    }
  }

  listGlossary(): GlossaryListDto {
    return { terms: glossaryList() }
  }

  /** Current model wiring and defaults, for the panel status badge and diagnostics. */
  async getStatus(): Promise<ExplainerStatusDto> {
    let dshLlmAvailable = false
    if (this.config.useDshModel && this.config.modelMode !== 'off') {
      try {
        await probeDshRoute(this.llmAccess())
        dshLlmAvailable = true
      } catch {
        dshLlmAvailable = false
      }
    }
    return {
      enabled: this.config.enabled,
      modelMode: this.config.modelMode,
      useDshModel: this.config.useDshModel,
      gatewayUrl: this.config.gatewayUrl,
      gatewayModel: this.config.gatewayModel,
      gatewayKeyConfigured: gatewayCredentials(this.config, this.env).configured,
      cacheDir: this.cacheDir,
      maxFileBytes: this.config.maxFileBytes,
      analysisVersion: EXPLAINER_ANALYSIS_VERSION,
      promptVersion: EXPLAINER_PROMPT_VERSION,
      dshLlmAvailable,
    }
  }
}

function detectLanguageForSource(path: string): string {
  return detectLanguage(path)
}
