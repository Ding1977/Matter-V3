/**
 * Read-only shadow comparison for moving DSH onto the unified model gateway.
 *
 * Reads the gateway's `GET /v1/models` with a virtual key from
 * `MATTER_GATEWAY_KEY` or `--key-from <file>`, reads
 * `~/.dsh/profiles/<profile>/cordis.patch.yml`'s `llm-pi-ai.providers` model
 * set, and reports per-provider additions, removals, same-id fact differences,
 * and the DSH-provider-to-gateway-provider mapping. The default is a dry run:
 * it prints a summary and never writes DSH or gateway state. The key is never
 * printed; use `--json` for the full machine-readable report.
 */

import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { parse as parseYaml } from "yaml"

/** Reasoning effort map as declared by DSH or returned by the gateway. */
export type ReasoningEfforts = Readonly<Record<string, string | null>>

/** One model entry declared by DSH's `llm-pi-ai.providers.<provider>.models`. */
export interface DshModelFacts {
  readonly id: string
  readonly name?: string
  readonly contextWindow?: number
  readonly maxTokens?: number
  readonly input?: readonly string[]
  readonly reasoningEfforts?: false | ReasoningEfforts
}

/** The DSH `llm-pi-ai` provider/model sets extracted from a profile patch. */
export interface DshModelSet {
  readonly providers: Readonly<Record<string, readonly DshModelFacts[]>>
}

/** Result of locating the `llm-pi-ai` row in a profile patch. */
export interface DshPatchConfig extends DshModelSet {
  readonly found: boolean
  readonly disabled: boolean
}

/** One model entry returned by `GET /v1/models`. */
export interface GatewayModel {
  readonly id: string
  readonly provider: string
  readonly model: string
  readonly name?: string
  readonly contextWindow?: number
  readonly maxTokens?: number
  readonly input?: readonly string[]
  readonly reasoningEfforts?: ReasoningEfforts
}

/** The gateway model set grouped by provider. */
export interface GatewayModelSet {
  readonly providers: Readonly<Record<string, readonly GatewayModel[]>>
}

/** One fact difference on a same-id model. */
export type FactValue = number | string[] | ReasoningEfforts | null

/** One rounded/sorted fact field difference. */
export interface ModelFactDiff {
  readonly field: "contextWindow" | "maxTokens" | "input" | "reasoningEfforts"
  readonly dsh: FactValue
  readonly gateway: FactValue
}

/** Same-id model fact differences. */
export interface ModelDiffDetail {
  readonly id: string
  readonly differences: readonly ModelFactDiff[]
}

/** How a DSH provider maps onto a gateway provider. */
export interface ProviderMapping {
  readonly dshProvider: string
  readonly gatewayProvider: string | null
  readonly via: "configured" | "same-name" | "none"
}

/** Counts for one provider comparison. */
export interface ProviderCounts {
  readonly dsh: number
  readonly gateway: number
  readonly common: number
  readonly gatewayOnly: number
  readonly dshOnly: number
  readonly different: number
}

/** Per-provider shadow comparison result. */
export interface ProviderDiff {
  readonly provider: string
  readonly dshProvider: string | null
  readonly gatewayProvider: string | null
  readonly counts: ProviderCounts
  readonly gatewayOnly: readonly string[]
  readonly dshOnly: readonly string[]
  readonly different: readonly ModelDiffDetail[]
}

/** Overall shadow comparison result. */
export interface ShadowReport {
  readonly mappings: readonly ProviderMapping[]
  readonly providers: readonly ProviderDiff[]
  readonly gatewayOnlyProviders: readonly string[]
  readonly dshOnlyProviders: readonly string[]
  readonly totals: {
    readonly dshProviders: number
    readonly gatewayProviders: number
    readonly dshModels: number
    readonly gatewayModels: number
    readonly commonModels: number
    readonly gatewayOnlyModels: number
    readonly dshOnlyModels: number
    readonly modelsWithDifferences: number
  }
}

/** Explicit DSH provider id to gateway provider id mapping; same-name is the fallback. */
export const DEFAULT_DSH_PROVIDER_MAP: Readonly<Record<string, string>> = Object.freeze({
  "opencode-go": "opencode-go",
  commandcode: "commandcode",
  zai: "zai",
  minimax: "minimax",
})

/** DSH provider whose model ids are already gateway-namespaced (`<provider>/<model>`). */
export const AGGREGATE_GATEWAY_PROVIDER = "matter-gateway"

/**
 * Expand a DSH `matter-gateway` provider into the gateway providers its model
 * ids name, so post-cutover comparisons land on the same provider groups as
 * the gateway's `/v1/models`. Non-aggregate profiles pass through unchanged.
 *
 * @param dsh - DSH provider/model sets extracted from a profile patch.
 * @returns provider sets with aggregate model ids split at the first `/`.
 */
export function normalizeAggregateProviders(dsh: DshModelSet): DshModelSet {
  const aggregate = dsh.providers[AGGREGATE_GATEWAY_PROVIDER]
  if (aggregate === undefined) return dsh
  const providers: Record<string, DshModelFacts[]> = {}
  for (const [provider, models] of Object.entries(dsh.providers)) {
    if (provider === AGGREGATE_GATEWAY_PROVIDER) continue
    providers[provider] = [...models]
  }
  for (const model of aggregate) {
    const slash = model.id.indexOf("/")
    if (slash <= 0) {
      const fallback = providers[AGGREGATE_GATEWAY_PROVIDER] ?? []
      if (!fallback.some((entry) => entry.id === model.id)) fallback.push(model)
      providers[AGGREGATE_GATEWAY_PROVIDER] = fallback
      continue
    }
    const provider = model.id.slice(0, slash)
    const modelId = model.id.slice(slash + 1)
    const projected = providers[provider] ?? []
    if (!projected.some((entry) => entry.id === modelId)) {
      projected.push({
        id: modelId,
        ...(model.name === undefined ? {} : { name: model.name }),
        ...(model.contextWindow === undefined ? {} : { contextWindow: model.contextWindow }),
        ...(model.maxTokens === undefined ? {} : { maxTokens: model.maxTokens }),
        ...(model.input === undefined ? {} : { input: model.input }),
        ...(model.reasoningEfforts === undefined ? {} : { reasoningEfforts: model.reasoningEfforts }),
      })
    }
    providers[provider] = projected
  }
  return { providers }
}

/** Options for formatting the human-readable dry-run summary. */
export interface SummaryOptions {
  readonly profile: string
  readonly patchPath: string
  readonly gatewayUrl: string
  readonly sampleLimit?: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function readString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key]
  return typeof value === "string" ? value : undefined
}

function readFiniteNumber(record: Record<string, unknown>, keys: readonly string[]): number | undefined {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === "number" && Number.isFinite(value)) return value
  }
  return undefined
}

function readStringArray(record: Record<string, unknown>, key: string): string[] | undefined {
  const value = record[key]
  if (!Array.isArray(value)) return undefined
  const strings: string[] = []
  for (const item of value) {
    if (typeof item === "string") strings.push(item)
  }
  return strings
}

function readReasoningEfforts(record: Record<string, unknown>, key: string): false | ReasoningEfforts | undefined {
  const value = record[key]
  if (value === false) return false
  if (!isRecord(value)) return undefined
  const efforts: Record<string, string | null> = {}
  for (const [level, wire] of Object.entries(value)) {
    if (typeof wire === "string" || wire === null) efforts[level] = wire
  }
  return efforts
}

function readDshModel(raw: unknown, provider: string): DshModelFacts {
  if (!isRecord(raw)) throw new Error(`DSH provider "${provider}" 的 model 条目不是对象`)
  const id = readString(raw, "id")
  if (id === undefined || id.trim() === "") {
    throw new Error(`DSH provider "${provider}" 存在缺少 id 的 model 条目`)
  }
  const name = readString(raw, "name")
  const contextWindow = readFiniteNumber(raw, ["contextWindow"])
  const maxTokens = readFiniteNumber(raw, ["maxTokens"])
  const input = readStringArray(raw, "input")
  const reasoningEfforts = readReasoningEfforts(raw, "reasoningEfforts")
  return {
    id,
    ...(name === undefined ? {} : { name }),
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(maxTokens === undefined ? {} : { maxTokens }),
    ...(input === undefined ? {} : { input }),
    ...(reasoningEfforts === undefined ? {} : { reasoningEfforts }),
  }
}

function findPiAiRow(patch: readonly unknown[]): Record<string, unknown> | undefined {
  let found: Record<string, unknown> | undefined
  const visit = (row: unknown): void => {
    if (!isRecord(row)) return
    if (row.id === "llm-pi-ai") found = row
    if (Array.isArray(row.insert)) {
      for (const child of row.insert) visit(child)
    }
  }
  for (const row of patch) visit(row)
  return found
}

/**
 * Locate the top-level `llm-pi-ai` patch row (or an inserted row with that id)
 * and extract only `config.providers.<provider>.models`. It does not evaluate
 * Cordis patch semantics or any other plugin row.
 *
 * @param patch - parsed YAML document from `cordis.patch.yml`.
 * @returns whether the row exists, whether it is disabled, and its provider model sets.
 */
export function extractDshProvidersFromPatch(patch: unknown): DshPatchConfig {
  if (!Array.isArray(patch)) throw new Error("cordis.patch.yml 顶层必须是数组")
  const row = findPiAiRow(patch)
  if (row === undefined) return { found: false, disabled: false, providers: {} }
  const config = row.config
  const rawProviders = isRecord(config) ? config.providers : undefined
  if (!isRecord(rawProviders)) {
    throw new Error("llm-pi-ai 行缺少 config.providers 对象")
  }
  const providers: Record<string, DshModelFacts[]> = {}
  for (const provider of Object.keys(rawProviders).sort()) {
    const rawProfile = rawProviders[provider]
    if (!isRecord(rawProfile)) throw new Error(`DSH provider "${provider}" 的配置不是对象`)
    const rawModels = rawProfile.models
    const models: DshModelFacts[] = []
    if (Array.isArray(rawModels)) {
      for (const rawModel of rawModels) models.push(readDshModel(rawModel, provider))
    }
    providers[provider] = models
  }
  return {
    found: true,
    disabled: row.disabled === true,
    providers,
  }
}

function readGatewayModel(raw: unknown): GatewayModel {
  if (!isRecord(raw)) throw new Error("网关 /v1/models 的 data 条目不是对象")
  const id = readString(raw, "id")
  if (id === undefined || id.trim() === "") throw new Error("网关 /v1/models 存在缺少 id 的模型")
  let provider = readString(raw, "provider")
  let model = readString(raw, "model")
  const slash = id.indexOf("/")
  if (provider === undefined || provider === "") {
    if (slash <= 0) throw new Error(`网关模型 "${id}" 缺少 provider 且 id 不含 "/"`)
    provider = id.slice(0, slash)
  }
  if (model === undefined || model === "") {
    const prefix = `${provider}/`
    if (!id.startsWith(prefix)) throw new Error(`网关模型 "${id}" 无法从 id 推导 model`)
    model = id.slice(prefix.length)
  }
  const name = readString(raw, "name") ?? readString(raw, "display_name")
  const contextWindow = readFiniteNumber(raw, ["contextWindow", "context_window"])
  const maxTokens = readFiniteNumber(raw, ["maxTokens", "max_tokens"])
  const input = readStringArray(raw, "input") ?? readStringArray(raw, "inputModalities")
  const reasoningEfforts = readReasoningEfforts(raw, "reasoningEfforts") ?? readReasoningEfforts(raw, "reasoning_efforts")
  const efforts = reasoningEfforts === false ? undefined : reasoningEfforts
  return {
    id,
    provider,
    model,
    ...(name === undefined ? {} : { name }),
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(maxTokens === undefined ? {} : { maxTokens }),
    ...(input === undefined ? {} : { input }),
    ...(efforts === undefined ? {} : { reasoningEfforts: efforts }),
  }
}

/**
 * Validate and group the gateway's `/v1/models` JSON payload by provider.
 *
 * @param payload - parsed JSON response from `GET /v1/models`.
 * @returns gateway models grouped by provider, sorted by provider and model id.
 */
export function parseGatewayModelsPayload(payload: unknown): GatewayModelSet {
  if (!isRecord(payload)) throw new Error("网关 /v1/models 响应不是对象")
  if (!Array.isArray(payload.data)) throw new Error("网关 /v1/models 响应缺少 data 数组")
  const grouped = new Map<string, GatewayModel[]>()
  const seen = new Set<string>()
  for (const raw of payload.data) {
    const model = readGatewayModel(raw)
    if (seen.has(model.id)) throw new Error(`网关 /v1/models 存在重复模型 id "${model.id}"`)
    seen.add(model.id)
    const list = grouped.get(model.provider) ?? []
    list.push(model)
    grouped.set(model.provider, list)
  }
  const providers: Record<string, GatewayModel[]> = {}
  for (const provider of [...grouped.keys()].sort()) {
    const models = grouped.get(provider) ?? []
    providers[provider] = models.sort((left, right) => left.id.localeCompare(right.id))
  }
  return { providers }
}

function normalizeInput(input: readonly string[] | undefined): string[] | null {
  if (input === undefined || input.length === 0) return null
  return [...new Set(input)].sort()
}

function normalizeReasoning(efforts: false | ReasoningEfforts | undefined): ReasoningEfforts | null {
  if (efforts === undefined || efforts === false) return null
  const entries = Object.entries(efforts).sort(([left], [right]) => left.localeCompare(right))
  if (entries.length === 0) return null
  const normalized: Record<string, string | null> = {}
  for (const [level, wire] of entries) normalized[level] = wire
  return normalized
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

/**
 * Compare limit and capability facts for two entries sharing the same model id.
 *
 * @param dsh - DSH model profile.
 * @param gateway - gateway model entry.
 * @returns one entry per differing field; empty when the declared facts agree.
 */
export function compareModelFacts(dsh: DshModelFacts, gateway: GatewayModel): ModelFactDiff[] {
  const differences: ModelFactDiff[] = []
  const dshContext = dsh.contextWindow ?? null
  const gatewayContext = gateway.contextWindow ?? null
  if (dshContext !== gatewayContext) {
    differences.push({ field: "contextWindow", dsh: dshContext, gateway: gatewayContext })
  }
  const dshMax = dsh.maxTokens ?? null
  const gatewayMax = gateway.maxTokens ?? null
  if (dshMax !== gatewayMax) {
    differences.push({ field: "maxTokens", dsh: dshMax, gateway: gatewayMax })
  }
  const dshInput = normalizeInput(dsh.input)
  const gatewayInput = normalizeInput(gateway.input)
  if (!sameJson(dshInput, gatewayInput)) {
    differences.push({ field: "input", dsh: dshInput, gateway: gatewayInput })
  }
  const dshReasoning = normalizeReasoning(dsh.reasoningEfforts)
  const gatewayReasoning = normalizeReasoning(gateway.reasoningEfforts)
  if (!sameJson(dshReasoning, gatewayReasoning)) {
    differences.push({ field: "reasoningEfforts", dsh: dshReasoning, gateway: gatewayReasoning })
  }
  return differences
}

function buildProviderDiff(
  provider: string,
  dshProvider: string | null,
  gatewayProvider: string | null,
  dshModels: readonly DshModelFacts[],
  gatewayModels: readonly GatewayModel[],
): ProviderDiff {
  const dshMap = new Map(dshModels.map((model) => [model.id, model]))
  const gatewayMap = new Map(gatewayModels.map((model) => [model.model, model]))
  const gatewayOnly: string[] = []
  for (const model of [...gatewayModels].sort((left, right) => left.id.localeCompare(right.id))) {
    if (!dshMap.has(model.model)) gatewayOnly.push(model.id)
  }
  const dshOnly: string[] = []
  for (const model of [...dshModels].sort((left, right) => left.id.localeCompare(right.id))) {
    if (!gatewayMap.has(model.id)) dshOnly.push(model.id)
  }
  const different: ModelDiffDetail[] = []
  let common = 0
  for (const id of [...dshMap.keys()].sort()) {
    const gateway = gatewayMap.get(id)
    if (gateway === undefined) continue
    const dsh = dshMap.get(id)
    if (dsh === undefined) continue
    common += 1
    const differences = compareModelFacts(dsh, gateway)
    if (differences.length > 0) different.push({ id: gateway.id, differences })
  }
  return {
    provider,
    dshProvider,
    gatewayProvider,
    counts: {
      dsh: dshMap.size,
      gateway: gatewayMap.size,
      common,
      gatewayOnly: gatewayOnly.length,
      dshOnly: dshOnly.length,
      different: different.length,
    },
    gatewayOnly,
    dshOnly,
    different,
  }
}

function resolveMapping(
  dshProvider: string,
  gatewayProviders: ReadonlySet<string>,
  providerMap: Readonly<Record<string, string>>,
): ProviderMapping {
  const configured = providerMap[dshProvider]
  if (configured !== undefined && gatewayProviders.has(configured)) {
    return { dshProvider, gatewayProvider: configured, via: "configured" }
  }
  if (gatewayProviders.has(dshProvider)) {
    return { dshProvider, gatewayProvider: dshProvider, via: "same-name" }
  }
  return { dshProvider, gatewayProvider: null, via: "none" }
}

/**
 * Compute the full shadow diff between DSH's configured `llm-pi-ai` providers
 * and the gateway's `/v1/models` projection.
 *
 * @param dsh - DSH provider/model sets.
 * @param gateway - gateway provider/model sets.
 * @param providerMap - explicit DSH provider to gateway provider mapping.
 * @returns mappings, per-provider diffs, and totals.
 */
export function computeShadowReport(
  dsh: DshModelSet,
  gateway: GatewayModelSet,
  providerMap: Readonly<Record<string, string>> = DEFAULT_DSH_PROVIDER_MAP,
): ShadowReport {
  const projected = normalizeAggregateProviders(dsh)
  const dshProviders = Object.keys(projected.providers).sort()
  const gatewayProviders = Object.keys(gateway.providers).sort()
  const gatewayProviderSet = new Set(gatewayProviders)
  const mappings: ProviderMapping[] = []
  const mappedGatewayProviders = new Set<string>()
  const providerDiffs: ProviderDiff[] = []

  for (const dshProvider of dshProviders) {
    const mapping = resolveMapping(dshProvider, gatewayProviderSet, providerMap)
    mappings.push(mapping)
    if (mapping.gatewayProvider !== null) mappedGatewayProviders.add(mapping.gatewayProvider)
    const dshModels = projected.providers[dshProvider] ?? []
    const gatewayModels = mapping.gatewayProvider === null
      ? []
      : gateway.providers[mapping.gatewayProvider] ?? []
    providerDiffs.push(buildProviderDiff(
      mapping.gatewayProvider ?? dshProvider,
      dshProvider,
      mapping.gatewayProvider,
      dshModels,
      gatewayModels,
    ))
  }

  const gatewayOnlyProviders = gatewayProviders.filter((provider) => !mappedGatewayProviders.has(provider))
  for (const gatewayProvider of gatewayOnlyProviders) {
    providerDiffs.push(buildProviderDiff(
      gatewayProvider,
      null,
      gatewayProvider,
      [],
      gateway.providers[gatewayProvider] ?? [],
    ))
  }
  providerDiffs.sort((left, right) => left.provider.localeCompare(right.provider))

  const totals = providerDiffs.reduce(
    (sum, diff) => ({
      dshProviders: sum.dshProviders,
      gatewayProviders: sum.gatewayProviders,
      dshModels: sum.dshModels + diff.counts.dsh,
      gatewayModels: sum.gatewayModels + diff.counts.gateway,
      commonModels: sum.commonModels + diff.counts.common,
      gatewayOnlyModels: sum.gatewayOnlyModels + diff.counts.gatewayOnly,
      dshOnlyModels: sum.dshOnlyModels + diff.counts.dshOnly,
      modelsWithDifferences: sum.modelsWithDifferences + diff.counts.different,
    }),
    {
      dshProviders: dshProviders.length,
      gatewayProviders: gatewayProviders.length,
      dshModels: 0,
      gatewayModels: 0,
      commonModels: 0,
      gatewayOnlyModels: 0,
      dshOnlyModels: 0,
      modelsWithDifferences: 0,
    },
  )

  return {
    mappings,
    providers: providerDiffs,
    gatewayOnlyProviders,
    dshOnlyProviders: mappings.filter((mapping) => mapping.gatewayProvider === null).map((mapping) => mapping.dshProvider),
    totals,
  }
}

/**
 * Extract a gateway virtual key from a JSON key-store document.
 *
 * @param text - trimmed JSON text.
 * @param sourceLabel - non-secret label used in diagnostics.
 * @param preferredAgent - optional agent whose active key is preferred when present.
 * @returns trimmed key value.
 */
export function extractGatewayKeyFromJson(text: string, sourceLabel: string, preferredAgent?: string): string {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error(`${sourceLabel} 不是有效 JSON`)
  }
  if (!isRecord(parsed)) throw new Error(`${sourceLabel} 不是对象`)
  if (typeof parsed.key === "string" && parsed.key.trim() !== "") return parsed.key.trim()
  if (Array.isArray(parsed.keys)) {
    const active: { readonly key: string; readonly agent?: string }[] = []
    for (const entry of parsed.keys) {
      if (!isRecord(entry) || entry.revokedAt !== undefined) continue
      if (typeof entry.key !== "string" || entry.key.trim() === "") continue
      active.push({
        key: entry.key.trim(),
        ...(typeof entry.agent === "string" ? { agent: entry.agent } : {}),
      })
    }
    const chosen = preferredAgent === undefined
      ? active[0]
      : active.find((entry) => entry.agent === preferredAgent) ?? active[0]
    if (chosen !== undefined) return chosen.key
    throw new Error(`${sourceLabel} 中没有可用的未吊销虚拟 key`)
  }
  throw new Error(`${sourceLabel} 缺少 key 字段或 keys 数组`)
}

/**
 * Extract a gateway virtual key from plain text or a gateway key-store JSON
 * document. The returned key is never included in thrown error messages.
 *
 * @param text - file contents (`vk-...` or `{"key": ...}` / `{"keys": [...]}`).
 * @param sourceLabel - non-secret label used in diagnostics.
 * @returns trimmed key value.
 */
export function extractGatewayKey(text: string, sourceLabel: string): string {
  const trimmed = text.trim()
  if (trimmed === "") throw new Error(`${sourceLabel} 为空`)
  if (trimmed.startsWith("{")) return extractGatewayKeyFromJson(trimmed, sourceLabel)
  return trimmed
}

/** Options for resolving the virtual key without exposing it to logs. */
export interface GatewayKeyOptions {
  readonly env: Readonly<Record<string, string | undefined>>
  readonly keyFrom?: string
  readonly readFile?: (path: string) => string
}

/**
 * Resolve a virtual key from `--key-from` with the caller's extractor, then
 * `MATTER_GATEWAY_KEY`. Read failures report only the path.
 *
 * @param options - environment and optional key file path.
 * @param extract - key text extractor.
 * @returns trimmed virtual key.
 */
export function resolveGatewayKeyWith(
  options: GatewayKeyOptions,
  extract: (text: string, sourceLabel: string) => string,
): string {
  if (options.keyFrom !== undefined) {
    const readFile = options.readFile ?? ((path: string) => readFileSync(path, "utf8"))
    let text: string
    try {
      text = readFile(options.keyFrom)
    } catch {
      throw new Error(`无法读取 key 文件 ${options.keyFrom}`)
    }
    return extract(text, `key 文件 ${options.keyFrom}`)
  }
  const envKey = options.env.MATTER_GATEWAY_KEY
  if (typeof envKey === "string" && envKey.trim() !== "") return envKey.trim()
  throw new Error("未提供网关虚拟 key：请设置 MATTER_GATEWAY_KEY 或使用 --key-from <文件>")
}

/**
 * Resolve the gateway virtual key from `--key-from` first, then
 * `MATTER_GATEWAY_KEY`. Read failures report only the path.
 *
 * @param options - environment and optional key file path.
 * @returns trimmed virtual key.
 */
export function resolveGatewayKey(options: GatewayKeyOptions): string {
  return resolveGatewayKeyWith(options, extractGatewayKey)
}

/**
 * Redact credential-shaped tokens from diagnostic text before printing.
 *
 * @param text - raw diagnostic text.
 * @returns text with `vk-`/`sk-` tokens and Bearer values replaced.
 */
export function redactSecrets(text: string): string {
  return text
    .replace(/\b(?:vk|sk)-[A-Za-z0-9_-]{8,}\b/g, "<redacted>")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer <redacted>")
}

/** Options for fetching the gateway model list. */
export interface FetchGatewayModelsOptions {
  readonly gatewayUrl: string
  readonly key: string
  readonly timeoutMs?: number
  readonly fetchImpl?: typeof fetch
}

/**
 * Fetch `GET /v1/models` with a Bearer virtual key and normalize its payload.
 * Upstream/network errors are redacted before being thrown.
 *
 * @param options - gateway URL, key, timeout, and optional fetch implementation.
 * @returns grouped gateway models.
 */
export async function fetchGatewayModels(options: FetchGatewayModelsOptions): Promise<GatewayModelSet> {
  const baseUrl = options.gatewayUrl.replace(/\/+$/, "")
  const fetchImpl = options.fetchImpl ?? fetch
  let response: Response
  try {
    response = await fetchImpl(`${baseUrl}/v1/models`, {
      method: "GET",
      headers: { Authorization: `Bearer ${options.key}` },
      signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
    })
  } catch (error) {
    const detail = error instanceof Error ? redactSecrets(error.message) : "请求失败"
    throw new Error(`请求网关 /v1/models 失败：${detail}`)
  }
  if (!response.ok) {
    let body = ""
    try {
      body = await response.text()
    } catch {
      body = ""
    }
    const trimmed = body.trim()
    const detail = trimmed === "" ? "" : `：${redactSecrets(trimmed).slice(0, 200)}`
    throw new Error(`网关 /v1/models 返回 HTTP ${response.status}${detail}`)
  }
  let payload: unknown
  try {
    payload = await response.json()
  } catch {
    throw new Error("网关 /v1/models 响应不是有效 JSON")
  }
  return parseGatewayModelsPayload(payload)
}

function formatFactValue(value: FactValue): string {
  if (value === null) return "未声明"
  return JSON.stringify(value)
}

function formatList(title: string, items: readonly string[], sampleLimit: number): string[] {
  if (items.length === 0) return [`  ${title}: 无`]
  const shown = items.slice(0, sampleLimit)
  const hidden = items.length - shown.length
  const suffix = hidden > 0 ? ` …（共 ${items.length} 个，完整列表见 --json）` : ""
  return [`  ${title}（${items.length}）: ${shown.join(", ")}${suffix}`]
}

function viaLabel(via: ProviderMapping["via"]): string {
  if (via === "configured") return "显式映射"
  if (via === "same-name") return "同名"
  return "无对应"
}

/**
 * Format the dry-run summary printed by default. It never receives or prints
 * any key material.
 *
 * @param report - computed shadow report.
 * @param options - profile, path, gateway URL, and sample limit.
 * @returns multi-line human-readable summary.
 */
export function formatSummary(report: ShadowReport, options: SummaryOptions): string {
  const sampleLimit = options.sampleLimit ?? 8
  const lines: string[] = [
    "DSH 走网关影子对比（dry-run，只读；未改动 DSH 配置或网关）",
    `DSH profile: ${options.profile}`,
    `DSH patch: ${options.patchPath}`,
    `网关: ${options.gatewayUrl.replace(/\/+$/, "")}/v1/models（仅含所用 key 的白名单与可见模型）`,
    "",
    "映射表（DSH llm-pi-ai.providers → 网关 provider）:",
  ]
  if (report.mappings.length === 0) {
    lines.push("  （DSH llm-pi-ai.providers 为空）")
  } else {
    for (const mapping of report.mappings) {
      const target = mapping.gatewayProvider ?? "（网关无对应 provider）"
      lines.push(`  ${mapping.dshProvider} → ${target}（${viaLabel(mapping.via)}）`)
    }
  }
  lines.push("")
  lines.push(
    `总计：网关 ${report.totals.gatewayModels} 模型（${report.totals.gatewayProviders} 家）`
    + ` / DSH llm-pi-ai ${report.totals.dshModels} 模型（${report.totals.dshProviders} 家）`
    + `；共有 ${report.totals.commonModels}`
    + `；网关有/DSH 无（切换后可新增）${report.totals.gatewayOnlyModels}`
    + `；DSH 有/网关无（切换后会丢）${report.totals.dshOnlyModels}`
    + `；同名不同 limit/能力 ${report.totals.modelsWithDifferences} 模型`,
  )
  const gatewayOnlyProviders = report.gatewayOnlyProviders.length === 0
    ? "无"
    : report.gatewayOnlyProviders.map((provider) => {
      const diff = report.providers.find((entry) => entry.provider === provider)
      return `${provider}（${diff?.counts.gateway ?? 0}）`
    }).join(", ")
  lines.push(`网关独有 provider（DSH llm-pi-ai 无，切换后可新增）: ${gatewayOnlyProviders}`)
  lines.push(`DSH 独有 provider（网关无，切换后会丢）: ${report.dshOnlyProviders.length === 0 ? "无" : report.dshOnlyProviders.join(", ")}`)
  lines.push("")
  lines.push("分 provider 差异:")
  for (const diff of report.providers) {
    const dshLabel = diff.dshProvider ?? "无"
    const gatewayLabel = diff.gatewayProvider ?? "无"
    lines.push(
      `[${diff.provider}] DSH=${dshLabel} / 网关=${gatewayLabel}`
      + ` / DSH ${diff.counts.dsh} / 网关 ${diff.counts.gateway} / 共有 ${diff.counts.common}`
      + ` / 网关有DSH无 ${diff.counts.gatewayOnly} / DSH有网关无 ${diff.counts.dshOnly}`
      + ` / 同名差异 ${diff.counts.different}`,
    )
    lines.push(...formatList("网关有/DSH 无（切换后可新增）", diff.gatewayOnly, sampleLimit))
    lines.push(...formatList("DSH 有/网关无（切换后会丢）", diff.dshOnly, sampleLimit))
    if (diff.different.length === 0) {
      lines.push("  同名不同 limit/能力: 无")
    } else {
      lines.push(`  同名不同 limit/能力（${diff.different.length}）:`)
      for (const item of diff.different.slice(0, sampleLimit)) {
        const fields = item.differences
          .map((entry) => `${entry.field} DSH=${formatFactValue(entry.dsh)} / 网关=${formatFactValue(entry.gateway)}`)
          .join("; ")
        lines.push(`    - ${item.id}: ${fields}`)
      }
      if (diff.different.length > sampleLimit) {
        lines.push(`    …（共 ${diff.different.length} 个，完整列表见 --json）`)
      }
    }
  }
  return lines.join("\n")
}

/** Shared base options parsed by both DSH gateway scripts. */
export interface GatewayCliBaseOptions {
  readonly profile: string
  readonly patchPath?: string
  readonly gatewayUrl: string
  readonly keyFrom?: string
  readonly timeoutMs: number
  readonly modeEnabled: boolean
}

/**
 * Parse the CLI options shared by the projector and shadow scripts.
 *
 * @param argv - arguments after the script path.
 * @param env - environment used for the default gateway URL.
 * @param modeFlag - script-specific boolean flag (`--check` or `--json`).
 * @returns parsed base options plus whether `modeFlag` was provided.
 */
export function parseGatewayCliArgs(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  modeFlag: "--check" | "--json",
): GatewayCliBaseOptions {
  let profile = "desktop"
  let patchPath: string | undefined
  let gatewayUrl = env.MATTER_GATEWAY_URL?.trim() || "http://127.0.0.1:4320"
  let keyFrom: string | undefined
  let timeoutMs = 10_000
  let modeEnabled = false
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    const next = (): string => {
      const value = argv[index + 1]
      if (value === undefined) throw new Error(`${arg} 缺少参数`)
      index += 1
      return value
    }
    if (arg === "--") continue
    else if (arg === "--profile") profile = next()
    else if (arg === "--patch") patchPath = next()
    else if (arg === "--gateway") gatewayUrl = next()
    else if (arg === "--key-from") keyFrom = next()
    else if (arg === "--timeout-ms") {
      const parsed = Number.parseInt(next(), 10)
      if (!Number.isFinite(parsed) || parsed <= 0) throw new Error("--timeout-ms 必须是正整数")
      timeoutMs = parsed
    } else if (arg === modeFlag) modeEnabled = true
    else throw new Error(`未知参数：${arg}`)
  }
  return {
    profile,
    ...(patchPath === undefined ? {} : { patchPath }),
    gatewayUrl,
    ...(keyFrom === undefined ? {} : { keyFrom }),
    timeoutMs,
    modeEnabled,
  }
}

/**
 * Resolve the default `cordis.patch.yml` path for one DSH profile.
 *
 * @param profile - DSH profile name.
 * @param env - environment used for `DSH_HOME`.
 * @returns profile patch path.
 */
export function defaultDshPatchPath(profile: string, env: Readonly<Record<string, string | undefined>>): string {
  const dshHome = env.DSH_HOME?.trim() || join(homedir(), ".dsh")
  return join(dshHome, "profiles", profile, "cordis.patch.yml")
}

interface CliOptions {
  readonly profile: string
  readonly patchPath?: string
  readonly gatewayUrl: string
  readonly keyFrom?: string
  readonly timeoutMs: number
  readonly json: boolean
}

const USAGE = [
  "用法: tsx scripts/llm-gateway-dsh-shadow.ts [选项]",
  "",
  "选项:",
  "  --profile <name>      DSH profile 名（默认 desktop）",
  "  --patch <path>        直接指定 cordis.patch.yml（覆盖 --profile 推导路径）",
  "  --gateway <url>       网关地址（默认 MATTER_GATEWAY_URL 或 http://127.0.0.1:4320）",
  "  --key-from <file>     虚拟 key 文件（纯文本或 gateway-keys.json；优先于环境变量）",
  "  --timeout-ms <ms>     网关请求超时（默认 10000）",
  "  --json                输出完整 JSON 报告",
  "  --help                显示帮助",
  "",
  "key 也可来自环境变量 MATTER_GATEWAY_KEY；脚本只读、不打印 key、不改 DSH。",
].join("\n")

function parseCliArgs(argv: readonly string[], env: Readonly<Record<string, string | undefined>>): CliOptions {
  const { modeEnabled, ...base } = parseGatewayCliArgs(argv, env, "--json")
  return { ...base, json: modeEnabled }
}

function defaultPatchPath(profile: string, env: Readonly<Record<string, string | undefined>>): string {
  return defaultDshPatchPath(profile, env)
}

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2)
  if (rawArgs.includes("--help") || rawArgs.includes("-h")) {
    console.log(USAGE)
    return
  }
  const options = parseCliArgs(rawArgs, process.env)
  const patchPath = options.patchPath ?? defaultPatchPath(options.profile, process.env)
  let patchText: string
  try {
    patchText = readFileSync(patchPath, "utf8")
  } catch {
    throw new Error(`无法读取 DSH patch 文件 ${patchPath}`)
  }
  let patchDocument: unknown
  try {
    patchDocument = parseYaml(patchText)
  } catch (error) {
    const message = error instanceof Error ? redactSecrets(error.message) : "YAML 解析失败"
    throw new Error(`无法解析 ${patchPath}：${message}`)
  }
  const dsh = extractDshProvidersFromPatch(patchDocument)
  if (!dsh.found) throw new Error(`未在 ${patchPath} 找到 llm-pi-ai 行`)
  const key = resolveGatewayKey({
    env: process.env,
    ...(options.keyFrom === undefined ? {} : { keyFrom: options.keyFrom }),
  })
  const gateway = await fetchGatewayModels({
    gatewayUrl: options.gatewayUrl,
    key,
    timeoutMs: options.timeoutMs,
  })
  const report = computeShadowReport(dsh, gateway)
  if (options.json) {
    const payload = {
      version: 1,
      mode: "dry-run",
      profile: options.profile,
      patch: patchPath,
      gatewayUrl: options.gatewayUrl.replace(/\/+$/, ""),
      report,
    }
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`)
    return
  }
  console.log(formatSummary(report, { profile: options.profile, patchPath, gatewayUrl: options.gatewayUrl }))
}

const entryPoint = process.argv[1]
if (entryPoint !== undefined && import.meta.url === pathToFileURL(entryPoint).href) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? redactSecrets(error.message) : "未知错误"
    console.error(`影子对比失败：${message}`)
    process.exitCode = 1
  })
}
