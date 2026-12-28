/**
 * Model generation seam:
 *  1. DSH configured LLM service (`ctx.get('llm')` + `ctx.get('agentDefaultModel')`)
 *  2. Local OpenAI-compatible gateway (`http://127.0.0.1:4320/v1` default)
 *  3. Rule fallback lives in explainer/rules (this module returns failures)
 *
 * Only a redacted structural outline + short excerpts leave the Host, never
 * credentials or whole files. Output is parsed as strict JSON and can only
 * phrase already-parsed block ids; it can never invent new line evidence.
 */
import type {} from '@deepseek-ai/dsh-llm/types'
import type { FileAnalysis } from './analyzer.ts'
import type { ModelInfoDto } from '../shared/remote-types.ts'
import { EXPLAINER_PROMPT_VERSION } from '../shared/remote-types.ts'
import { modelInfoLabel } from './rules.ts'

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    'code-explainer': true
  }
}

type JsonRecord = Record<string, unknown>

interface LlmChunkLike {
  type?: unknown
  text?: unknown
  blockType?: unknown
  block?: { type?: unknown }
  reason?: { kind?: unknown; failure?: { code?: unknown; message?: unknown } }
}

interface LlmPreparedCallLike {
  readonly config?: JsonRecord
  stream(options: JsonRecord): AsyncIterable<LlmChunkLike>
}

interface LlmModelMetadataLike {
  reasoning?: { efforts?: ReadonlyArray<{ id?: unknown }> }
}

type ConfigureCallLike = (controls: JsonRecord, model: LlmModelMetadataLike) => JsonRecord

interface LlmRuntimeLike {
  listProviders(): readonly { id?: unknown; name?: unknown }[]
  listModels(provider: string): Promise<readonly { id?: unknown; name?: unknown }[]>
  prepareCall(config: JsonRecord, signal?: AbortSignal, configure?: ConfigureCallLike): Promise<LlmPreparedCallLike>
}

interface DefaultModelLike {
  currentSelection(): { provider?: unknown; model?: unknown; reasoningEffort?: unknown }
}

export interface LlmServiceAccess {
  llm?: unknown
  defaultModel?: unknown
}

export interface ModelRuntimeConfig {
  readonly modelMode: 'auto' | 'off'
  readonly useDshModel: boolean
  readonly gatewayUrl: string
  readonly gatewayModel: string
  readonly gatewayKeyEnv: string
  readonly dshModelTimeoutMs: number
  readonly gatewayTimeoutMs: number
}

export type ModelRoute =
  | {
    readonly channel: 'dsh-llm'
    readonly providerId: string
    readonly modelId: string
    readonly modelInfo: ModelInfoDto
    readonly identity: string
    readonly reasoningEffort?: unknown
  }
  | {
    readonly channel: 'gateway'
    readonly modelId: string
    readonly modelInfo: ModelInfoDto
    readonly identity: string
    readonly baseUrl: string
    readonly apiKey: string
  }

export class ModelUnavailableError extends Error {
  constructor(readonly reason: string, message = reason) {
    super(message)
    this.name = 'ModelUnavailableError'
  }
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null
}

function asDshRuntime(access: LlmServiceAccess): { llm: LlmRuntimeLike; defaultModel?: DefaultModelLike } {
  const llm = access.llm as Partial<LlmRuntimeLike> | undefined
  if (!llm || typeof llm.listProviders !== 'function' || typeof llm.listModels !== 'function' || typeof llm.prepareCall !== 'function') {
    throw new ModelUnavailableError('dsh-llm-unavailable')
  }
  const defaultModel = access.defaultModel as Partial<DefaultModelLike> | undefined
  return {
    llm: llm as LlmRuntimeLike,
    ...(typeof defaultModel?.currentSelection === 'function' ? { defaultModel: defaultModel as DefaultModelLike } : {}),
  }
}

function selectionOf(defaultModel: DefaultModelLike | undefined): { provider: string; model: string; reasoningEffort?: unknown } | undefined {
  if (defaultModel === undefined) return undefined
  try {
    const selection = defaultModel.currentSelection()
    if (!isRecord(selection)) return undefined
    if (typeof selection.provider !== 'string' || selection.provider.length === 0 || selection.provider.length > 200) return undefined
    if (typeof selection.model !== 'string' || selection.model.length === 0 || selection.model.length > 300) return undefined
    return {
      provider: selection.provider,
      model: selection.model,
      ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
    }
  } catch {
    return undefined
  }
}

/** Probe the DSH LLM service (no generation call) and choose a concrete model route. */
export async function probeDshRoute(access: LlmServiceAccess): Promise<ModelRoute> {
  const { llm, defaultModel } = asDshRuntime(access)
  let providers: { id: string }[]
  try {
    providers = llm.listProviders()
      .filter((row): row is { id: string; name?: unknown } => isRecord(row) && typeof row.id === 'string' && row.id.length > 0)
      .slice(0, 50)
      .map(row => ({ id: row.id }))
  } catch {
    throw new ModelUnavailableError('dsh-llm-catalog-unreadable')
  }
  if (providers.length === 0) throw new ModelUnavailableError('dsh-llm-no-provider')
  const preferred = selectionOf(defaultModel)
  let picked: { provider: string; model: string; reasoningEffort?: unknown } | undefined
  if (preferred !== undefined && providers.some(provider => provider.id === preferred.provider)) {
    picked = preferred
  } else {
    for (const provider of providers) {
      try {
        const models = await llm.listModels(provider.id)
        const model = models.find(row => isRecord(row) && typeof row.id === 'string' && row.id.length > 0 && row.id.length <= 300)
        if (model !== undefined && typeof model.id === 'string') {
          picked = { provider: provider.id, model: model.id }
          break
        }
      } catch {
        // One broken provider catalog must not hide another usable provider.
      }
    }
  }
  if (picked === undefined) throw new ModelUnavailableError('dsh-llm-no-model')
  const modelInfo: ModelInfoDto = {
    provider: 'dsh-llm',
    model: `${picked.provider}/${picked.model}`,
    isModel: true,
    label: modelInfoLabel('dsh-llm', `${picked.provider}/${picked.model}`),
  }
  return {
    channel: 'dsh-llm',
    providerId: picked.provider,
    modelId: picked.model,
    modelInfo,
    identity: `dsh:${picked.provider}/${picked.model}`,
    ...(picked.reasoningEffort === undefined ? {} : { reasoningEffort: picked.reasoningEffort }),
  }
}

function combineSignals(timeout: AbortSignal, external: AbortSignal | undefined): AbortSignal {
  return external === undefined ? timeout : AbortSignal.any([timeout, external])
}

function dshFailureReason(error: unknown): string {
  if (!isRecord(error)) return ''
  if (typeof error.code === 'string') return error.code
  const failure = error.failure
  if (isRecord(failure) && typeof failure.code === 'string') return failure.code
  return ''
}

/** Generate one explanation via the DSH LLM service. */
export async function completeDsh(
  access: LlmServiceAccess,
  route: Extract<ModelRoute, { channel: 'dsh-llm' }>,
  request: { system: string; prompt: string; timeoutMs: number; maxTokens?: number },
): Promise<{ text: string; provider: string; model: string }> {
  const { llm } = asDshRuntime(access)
  const timeout = AbortSignal.timeout(request.timeoutMs)
  const signal = combineSignals(timeout, undefined)
  const config: JsonRecord = {
    provider: route.providerId,
    model: route.modelId,
    ...(route.reasoningEffort === undefined ? {} : { reasoningEffort: route.reasoningEffort }),
    maxTokens: Math.max(256, Math.min(Math.trunc(request.maxTokens ?? 1536), 4096)),
  }
  const leastReasoning: ConfigureCallLike = (controls, model) => {
    const efforts = model?.reasoning?.efforts
    const effort = Array.isArray(efforts) ? efforts.find(entry => entry?.id === 'off') ?? efforts[0] : undefined
    return typeof effort?.id === 'string' && effort.id.length > 0 ? { ...controls, reasoningEffort: effort.id } : controls
  }
  let prepared: LlmPreparedCallLike
  try {
    prepared = await llm.prepareCall(config, signal, leastReasoning)
  } catch (error) {
    throw new ModelUnavailableError(`dsh-llm-prepare:${dshFailureReason(error) || 'failed'}`)
  }
  const options: JsonRecord = {
    ...(isRecord(prepared.config) ? prepared.config : {}),
    provider: route.providerId,
    model: route.modelId,
    system: request.system,
    messages: [{ role: 'user', content: [{ type: 'text', text: request.prompt }] }],
    signal,
    purpose: 'code-explainer',
  }
  let text = ''
  let terminal: { kind?: unknown; failure?: { code?: unknown } } | undefined
  try {
    for await (const incoming of prepared.stream(options) as AsyncIterable<unknown>) {
      if (!isRecord(incoming)) continue
      const chunk = incoming as LlmChunkLike
      if (chunk.type === 'text-delta') {
        if (typeof chunk.text !== 'string') throw new ModelUnavailableError('dsh-llm-invalid-chunk')
        text += chunk.text
        if (Buffer.byteLength(text, 'utf8') > 200_000) throw new ModelUnavailableError('dsh-llm-response-too-large')
      } else if (chunk.type === 'block-end' && chunk.block?.type === 'tool-call') {
        throw new ModelUnavailableError('dsh-llm-tool-call-rejected')
      } else if (chunk.type === 'finish') {
        terminal = chunk.reason
      }
    }
  } catch (error) {
    if (error instanceof ModelUnavailableError) throw error
    throw new ModelUnavailableError(`dsh-llm-stream:${dshFailureReason(error) || 'failed'}`)
  }
  if (terminal === undefined) throw new ModelUnavailableError('dsh-llm-no-finish')
  if (terminal.kind === 'error' || terminal.kind === 'aborted') {
    const code = typeof terminal.failure?.code === 'string' ? terminal.failure.code : terminal.kind
    throw new ModelUnavailableError(`dsh-llm-finish:${code}`)
  }
  if (terminal.kind !== 'stop') throw new ModelUnavailableError(`dsh-llm-finish:${String(terminal.kind)}`)
  if (text.trim() === '') throw new ModelUnavailableError('dsh-llm-empty-response')
  return { text, provider: route.providerId, model: route.modelId }
}

export function normalizeGatewayBaseUrl(input: string): string {
  const trimmed = input.trim().replace(/\/+$/, '')
  return trimmed.endsWith('/v1') ? trimmed : `${trimmed}/v1`
}

export function gatewayCredentials(config: Pick<ModelRuntimeConfig, 'gatewayUrl' | 'gatewayKeyEnv'>, env: Readonly<Record<string, string | undefined>>): {
  baseUrl: string
  apiKey: string
  configured: boolean
} {
  const baseUrl = normalizeGatewayBaseUrl(config.gatewayUrl)
  const raw = env[config.gatewayKeyEnv]
  const apiKey = typeof raw === 'string' ? raw.trim() : ''
  return { baseUrl, apiKey, configured: apiKey.length > 0 }
}

async function gatewayModels(
  baseUrl: string,
  apiKey: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<{ id: string }[]> {
  let response: Response
  try {
    response = await fetchImpl(`${baseUrl}/models`, {
      method: 'GET',
      headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch {
    throw new ModelUnavailableError('gateway-unreachable')
  }
  if (!response.ok) throw new ModelUnavailableError(`gateway-models-http-${response.status}`)
  let body: unknown
  try { body = await response.json() } catch { throw new ModelUnavailableError('gateway-models-bad-json') }
  if (!isRecord(body) || !Array.isArray(body.data)) throw new ModelUnavailableError('gateway-models-bad-shape')
  const models: { id: string }[] = []
  for (const row of body.data) {
    if (!isRecord(row) || typeof row.id !== 'string' || row.id.trim() === '') continue
    models.push({ id: row.id.trim() })
  }
  if (models.length === 0) throw new ModelUnavailableError('gateway-models-empty')
  return models
}

/** Probe the local gateway route; requires the bearer env key and either a configured model or /v1/models. */
export async function probeGatewayRoute(
  config: Pick<ModelRuntimeConfig, 'gatewayUrl' | 'gatewayModel' | 'gatewayKeyEnv' | 'gatewayTimeoutMs'>,
  env: Readonly<Record<string, string | undefined>>,
  fetchImpl: typeof fetch,
): Promise<ModelRoute> {
  const credentials = gatewayCredentials(config, env)
  if (!credentials.configured) throw new ModelUnavailableError('gateway-key-missing')
  let modelId = config.gatewayModel.trim()
  if (modelId === '') {
    const models = await gatewayModels(credentials.baseUrl, credentials.apiKey, fetchImpl, config.gatewayTimeoutMs)
    modelId = models[0]!.id
  }
  const modelInfo: ModelInfoDto = {
    provider: 'gateway',
    model: modelId,
    isModel: true,
    label: modelInfoLabel('gateway', modelId),
  }
  return {
    channel: 'gateway',
    modelId,
    modelInfo,
    identity: `gateway:${credentials.baseUrl}|${modelId}`,
    baseUrl: credentials.baseUrl,
    apiKey: credentials.apiKey,
  }
}

/** Generate one explanation through the OpenAI-compatible gateway `/chat/completions`. */
export async function completeGateway(
  route: Extract<ModelRoute, { channel: 'gateway' }>,
  request: { system: string; prompt: string; timeoutMs: number; maxTokens?: number },
  fetchImpl: typeof fetch,
): Promise<{ text: string; provider: string; model: string }> {
  let response: Response
  try {
    response = await fetchImpl(`${route.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${route.apiKey}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        model: route.modelId,
        messages: [
          { role: 'system', content: request.system },
          { role: 'user', content: request.prompt },
        ],
        temperature: 0,
        max_tokens: Math.max(256, Math.min(Math.trunc(request.maxTokens ?? 1536), 4096)),
        stream: false,
      }),
      signal: AbortSignal.timeout(request.timeoutMs),
    })
  } catch {
    throw new ModelUnavailableError('gateway-unreachable')
  }
  if (!response.ok) throw new ModelUnavailableError(`gateway-chat-http-${response.status}`)
  let body: unknown
  try { body = await response.json() } catch { throw new ModelUnavailableError('gateway-chat-bad-json') }
  if (!isRecord(body) || !Array.isArray(body.choices) || body.choices.length === 0) {
    throw new ModelUnavailableError('gateway-chat-bad-shape')
  }
  const choice = body.choices[0]
  const message = isRecord(choice) && isRecord(choice.message) ? choice.message : undefined
  const text = message !== undefined && typeof message.content === 'string'
    ? message.content
    : isRecord(choice) && typeof choice.text === 'string' ? choice.text : undefined
  if (text === undefined || text.trim() === '') throw new ModelUnavailableError('gateway-chat-empty-response')
  return { text, provider: 'gateway', model: route.modelId }
}

/** Redact likely secrets before short excerpts enter a model prompt. */
export function redactSensitive(text: string): string {
  return text
    .replace(/vk-[A-Za-z0-9_-]{8,}/g, 'vk-[redacted]')
    .replace(/\bsk-[A-Za-z0-9_-]{10,}\b/g, 'sk-[redacted]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/\b(api[_-]?key|secret|password|token)\b\s*[:=]\s*['"][^'"]{4,}['"]/gi, '$1: "[redacted]"')
    .replace(/\b[A-Fa-f0-9]{40,}\b/g, '[redacted-hex]')
}

export const EXPLANATION_SYSTEM_PROMPT = [
  '你是一位给完全不懂编程的中文读者讲解代码的助手。',
  '只能根据下面给出的“已解析文件结构”来讲解，不能编造文件里没有的函数、行为或关系，不能猜测。',
  '输出必须是严格 JSON（不要 markdown 代码围栏，不要多余文字），字段：',
  '{"oneLiner":"一句话说明这个文件负责什么","analogy":"用一个生活化比方说明这个文件像什么","detail":"详细说明文件结构和主要部分，分点写，引用给到的行号范围","blocks":{"<blockId>":{"role":"负责什么","whenUsed":"何时被用到","partners":"和谁配合（写名称与行号）"}}}',
  '要求：oneLiner 不超过 80 字；analogy 不超过 130 字；detail 不超过 600 字；',
  'blocks 只能使用下面列出的 blockId，每个 blockId 都要给出 role/whenUsed/partners 三项，每项不超过 150 字；',
  '全部用中文白话，不要用术语堆砌，不要出现“可能”“大概”“应该”这类猜测；缺少依据就写“依据不足，未判断”。',
].join('\n')

export interface ModelInputBlock {
  readonly id: string
  readonly kind: string
  readonly name: string
  readonly startLine: number
  readonly endLine: number
  readonly signature: string
  readonly excerpt: string
}

export function buildModelPrompt(analysis: FileAnalysis): { system: string; prompt: string; blocks: ModelInputBlock[] } {
  const name = analysis.path.replace(/\\/g, '/').split('/').pop() ?? analysis.path
  const blockInputs: ModelInputBlock[] = []
  const maxBlocks = 36
  for (const block of analysis.blocks.slice(0, maxBlocks)) {
    if (!['function', 'method', 'class', 'type', 'constant', 'export', 'section', 'python-function', 'python-class'].includes(block.kind)) continue
    const lines = analysis.lines.slice(block.startLine - 1, Math.min(block.endLine, block.startLine + 1))
    const excerpt = redactSensitive(lines.join(' ').replace(/\s+/g, ' ').trim()).slice(0, 180)
    blockInputs.push({
      id: block.id, kind: block.kind, name: block.name,
      startLine: block.startLine, endLine: block.endLine,
      signature: redactSensitive(block.signature).slice(0, 160),
      excerpt,
    })
  }
  const header = [
    `文件：${redactSensitive(name)}`,
    `语言：${analysis.language}`,
    `总行数：${analysis.totalLines}`,
    `文件分类：${analysis.classification.kind}（${analysis.classification.role}）`,
    `依据：${analysis.classification.reasons.join('；')}`,
    `导入：${analysis.imports.slice(0, 12).join(', ') || '无'}`,
    `导出：${analysis.exports.slice(0, 20).join(', ') || '无'}`,
  ].join('\n')
  const parts: string[] = [header, '已解析段落（只能使用这些 blockId）：']
  let length = parts.join('\n').length
  for (const block of blockInputs) {
    const line = `- id=${block.id} | ${block.kind} ${block.name} | 第${block.startLine}-${block.endLine}行 | 签名：${block.signature} | 首行摘录：${block.excerpt}`
    if (length + line.length > 6000) break
    parts.push(line)
    length += line.length + 1
  }
  return {
    system: EXPLANATION_SYSTEM_PROMPT,
    prompt: parts.join('\n'),
    blocks: blockInputs,
  }
}

export interface ParsedBlockText {
  readonly role?: string
  readonly whenUsed?: string
  readonly partners?: string
}

export interface ParsedModelExplanation {
  readonly oneLiner: string
  readonly analogy: string
  readonly detail: string
  readonly blocks: Readonly<Record<string, ParsedBlockText>>
}

function boundedText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim().replace(/[ \t]+/g, ' ')
  if (trimmed === '') return undefined
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed
}

function stripFences(text: string): string {
  return text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
}

/** Parse and validate the model's JSON answer; unknown/extra block ids are ignored. */
export function parseModelExplanation(raw: string, validBlockIds: ReadonlySet<string>): ParsedModelExplanation | undefined {
  if (raw.length > 200_000) return undefined
  const cleaned = stripFences(raw)
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start === -1 || end === -1 || end <= start) return undefined
  let parsed: unknown
  try { parsed = JSON.parse(cleaned.slice(start, end + 1)) } catch { return undefined }
  if (!isRecord(parsed)) return undefined
  const oneLiner = boundedText(parsed.oneLiner, 160)
  const analogy = boundedText(parsed.analogy, 260)
  const detail = boundedText(parsed.detail, 1400)
  if (oneLiner === undefined || analogy === undefined || detail === undefined) return undefined
  const blocks: Record<string, ParsedBlockText> = {}
  if (isRecord(parsed.blocks)) {
    for (const [id, value] of Object.entries(parsed.blocks)) {
      if (!validBlockIds.has(id) || !isRecord(value)) continue
      const role = boundedText(value.role, 320)
      const whenUsed = boundedText(value.whenUsed, 320)
      const rawPartners = Array.isArray(value.partners)
        ? value.partners.filter(item => typeof item === 'string').join('、')
        : value.partners
      const partners = boundedText(rawPartners, 240)
      const entry: { role?: string; whenUsed?: string; partners?: string } = {}
      if (role !== undefined) entry.role = role
      if (whenUsed !== undefined) entry.whenUsed = whenUsed
      if (partners !== undefined) entry.partners = partners
      if (Object.keys(entry).length > 0) blocks[id] = entry
    }
  }
  return { oneLiner, analogy, detail, blocks }
}

export interface ExplanationProviders {
  readonly dsh?: { readonly access: LlmServiceAccess; readonly route: Extract<ModelRoute, { channel: 'dsh-llm' }> }
  readonly gateway?: { readonly route: Extract<ModelRoute, { channel: 'gateway' }> }
}

export function promptVersionLabel(): string {
  return `v${EXPLAINER_PROMPT_VERSION}`
}
