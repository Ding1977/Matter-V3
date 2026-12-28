/**
 * Wire DTOs shared by the `dshCodeExplainer` Remote service and its Client
 * consumers. Every value is JSON-safe, camelCase, and uses epoch milliseconds.
 */
import type {} from '@deepseek-ai/dsh-typert-protocol'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    'code-explainer/invalid': { readonly field?: string; readonly reason?: string }
    'code-explainer/not-found': { readonly path?: string }
    'code-explainer/too-large': { readonly path?: string; readonly limit?: number }
    'code-explainer/unsupported': { readonly path?: string; readonly reason?: string }
    'code-explainer/forbidden': { readonly reason?: string }
    'code-explainer/unavailable': { readonly reason?: string }
  }
}

export const EXPLAINER_REMOTE_NAMESPACE = 'dshCodeExplainer'
export const EXPLAINER_PLUGIN_NAME = 'dsh-code-explainer'
export const EXPLAINER_PACKAGE_NAME = '@matter/dsh-code-explainer'
export const EXPLAINER_ANALYSIS_VERSION = 1
export const EXPLAINER_PROMPT_VERSION = 1

/** Stable error codes declared on RemoteErrorDetailsMap. */
export const EXPLAINER_ERROR_CODES = {
  invalid: 'code-explainer/invalid',
  notFound: 'code-explainer/not-found',
  tooLarge: 'code-explainer/too-large',
  unsupported: 'code-explainer/unsupported',
  forbidden: 'code-explainer/forbidden',
  unavailable: 'code-explainer/unavailable',
} as const

export type ExplainerErrorCode = (typeof EXPLAINER_ERROR_CODES)[keyof typeof EXPLAINER_ERROR_CODES]

/** Inclusive 1-based source line range. */
export interface LineRange {
  readonly startLine: number
  readonly endLine: number
}

export type ExplainBadge = 'entry' | 'core' | 'peripheral'

export type FileKind = 'entry' | 'code' | 'config' | 'test' | 'doc' | 'style' | 'data' | 'asset' | 'build' | 'unknown'

export type BlockKind =
  | 'header'
  | 'imports'
  | 'function'
  | 'method'
  | 'class'
  | 'type'
  | 'constant'
  | 'export'
  | 'comment'
  | 'section'
  | 'python-function'
  | 'python-class'

export interface FileClassificationDto {
  readonly kind: FileKind
  readonly role: string
  readonly badges: readonly ExplainBadge[]
  /** Structural reasons behind the classification (each one cites the path or a line range). */
  readonly reasons: readonly string[]
}

export interface BlockExplanationDto {
  readonly id: string
  readonly kind: BlockKind
  readonly name: string
  readonly startLine: number
  readonly endLine: number
  readonly signature?: string
  readonly evidence: LineRange
  readonly role: string
  readonly whenUsed: string
  readonly partners: readonly string[]
  readonly classifiedBy: 'rule' | 'model'
}

export interface GlossaryHitDto {
  readonly term: string
  readonly zh: string
  readonly explanation: string
  readonly line: number
  readonly count: number
}

export interface GlossaryTermDto {
  readonly term: string
  readonly zh: string
  readonly explanation: string
}

export interface ModelInfoDto {
  readonly provider: string
  readonly model: string
  /** False when no model was reached and the rule-based fallback wrote the explanation. */
  readonly isModel: boolean
  /** Human-facing badge: '未接模型' or e.g. '已接模型 · provider/model'. */
  readonly label: string
}

export interface FileCardSummaryDto {
  readonly oneLiner: string
  readonly analogy: string
  readonly detail: string
}

export interface FileExplanationDto {
  readonly path: string
  readonly displayPath: string
  readonly language: string
  readonly totalLines: number
  readonly contentHash: string
  readonly generatedAt: number
  readonly fromCache: boolean
  readonly model: ModelInfoDto
  readonly degradedReason?: string
  readonly classification: FileClassificationDto
  readonly summary: FileCardSummaryDto
  readonly blocks: readonly BlockExplanationDto[]
  readonly glossary: readonly GlossaryHitDto[]
  readonly imports: readonly string[]
  readonly exports: readonly string[]
}

export interface GetFileCardRequest {
  readonly path: string
  readonly sessionId?: string
}

export interface FileSourceDto {
  readonly path: string
  readonly text: string
  readonly totalLines: number
  readonly contentHash: string
  readonly language: string
  readonly truncated: boolean
}

export interface GetFileSourceRequest {
  readonly path: string
  readonly maxBytes?: number
}

export interface ExplainSelectionRequest {
  readonly path: string
  readonly selectedText: string
}

export interface SelectionExplanationDto {
  readonly path: string
  readonly selectedText: string
  readonly startLine: number
  readonly endLine: number
  readonly lineEvidence: LineRange
  readonly role: string
  readonly whenUsed: string
  readonly partners: readonly string[]
  readonly evidence: LineRange
  readonly classifiedBy: 'rule' | 'model'
  readonly block?: BlockExplanationDto
  readonly note?: string
}

export interface StructureNodeDto {
  readonly id: string
  readonly kind: 'root' | 'directory' | 'file' | 'section'
  readonly name: string
  readonly path: string
  readonly role: string
  readonly badges: readonly ExplainBadge[]
  readonly language?: string
  readonly lines?: number
  readonly line?: LineRange
  readonly detail?: string
  readonly children?: readonly StructureNodeDto[]
}

export interface WorkspaceStatsDto {
  readonly files: number
  readonly directories: number
  readonly codeFiles: number
  readonly truncated: boolean
  readonly skipped: readonly string[]
}

export interface WorkspaceMapDto {
  readonly root: string
  readonly name: string
  readonly role: string
  readonly badges: readonly ExplainBadge[]
  readonly children: readonly StructureNodeDto[]
  readonly stats: WorkspaceStatsDto
  readonly generatedAt: number
}

export interface GetWorkspaceMapRequest {
  readonly root: string
  readonly maxDepth?: number
  readonly maxFiles?: number
}

export interface TourStepDto {
  readonly order: number
  readonly title: string
  readonly description: string
  readonly path: string
  readonly startLine: number
  readonly endLine: number
  readonly evidence: string
  readonly kind: string
}

export interface TourDto {
  readonly root: string
  readonly title: string
  readonly steps: readonly TourStepDto[]
  readonly note?: string
  readonly generatedAt: number
}

export interface GetTourRequest {
  readonly root: string
  readonly maxSteps?: number
}

export interface GlossaryListDto {
  readonly terms: readonly GlossaryTermDto[]
}

export interface ExplainerStatusDto {
  readonly enabled: boolean
  readonly modelMode: 'auto' | 'off'
  readonly useDshModel: boolean
  readonly gatewayUrl: string
  readonly gatewayModel: string
  readonly gatewayKeyConfigured: boolean
  readonly cacheDir: string
  readonly maxFileBytes: number
  readonly analysisVersion: number
  readonly promptVersion: number
  readonly dshLlmAvailable: boolean
}

/** Client-side outcome shape returned by the generated Typert Remote methods. */
export type RemoteOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: { readonly code?: string; readonly message?: string; readonly details?: unknown } }
