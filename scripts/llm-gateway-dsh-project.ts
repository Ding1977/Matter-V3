/**
 * Project the local model gateway's visible catalog into DSH `llm-pi-ai`
 * provider blocks in a profile's `cordis.patch.yml`.
 *
 * The gateway is the catalog authority: this script reads `GET /v1/models`
 * with a virtual key from `MATTER_GATEWAY_KEY` or `--key-from <file>` and
 * rewrites only the bytes between the generated markers for
 * `matter-gateway.models` and the one `trae-agent` default-model entry. The
 * rest of the patch is preserved byte for byte. `--check` reports whether the
 * checked-in profile is current without writing; a stale profile exits 1.
 * Writes create a same-directory `.bak-gateway-<timestamp>` backup first.
 */

import {
  chmodSync,
  copyFileSync,
  existsSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { parse as parseYaml, stringify as stringifyYaml } from "yaml"
import {
  fetchGatewayModels,
  redactSecrets,
  type GatewayModel,
  type GatewayModelSet,
} from "./llm-gateway-dsh-shadow.ts"

/** Opening marker for the generated `matter-gateway.models` list. */
export const GATEWAY_MODELS_START = "# >>> matter-gateway models (generated) >>>"
/** Closing marker for the generated `matter-gateway.models` list. */
export const GATEWAY_MODELS_END = "# <<< matter-gateway models (generated) <<<"
/** Opening marker for the generated `trae-agent` default-model entry. */
export const TRAE_MODEL_START = "# >>> matter-gateway trae-agent default model (generated) >>>"
/** Closing marker for the generated `trae-agent` default-model entry. */
export const TRAE_MODEL_END = "# <<< matter-gateway trae-agent default model (generated) <<<"

/** DSH provider route served by the gateway's namespaced model catalog. */
export const GATEWAY_PROVIDER = "matter-gateway"
/** Minimal direct route kept for the unchanged `agent-default-model`. */
export const TRAE_PROVIDER = "trae-agent"
/** Bare model id the desktop and web `agent-default-model` rows keep using. */
export const TRAE_DEFAULT_MODEL = "deepseek-v4.1-flash-1214"

/** Input modalities accepted by DSH's `llm-pi-ai` model schema. */
export const DSH_INPUT_MODALITIES = ["text", "image"] as const
const DSH_INPUT_MODALITY_SET: ReadonlySet<string> = new Set(DSH_INPUT_MODALITIES)

/** One model entry written into DSH's `llm-pi-ai.providers.<route>.models`. */
export interface ProjectedModel {
  readonly id: string
  readonly name: string
  readonly contextWindow?: number
  readonly maxTokens?: number
  readonly input?: readonly string[]
  readonly reasoningEfforts?: Readonly<Record<string, string | null>>
}

/** Result of projecting a profile patch against the current gateway catalog. */
export interface ProjectionResult {
  readonly text: string
  readonly models: readonly ProjectedModel[]
  /** Visible Trae default model; omitted when the gateway hides or blocks it. */
  readonly traeModel?: ProjectedModel
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/**
 * Convert one gateway model into the DSH model profile written inside the
 * marker block. Optional facts are omitted when the gateway does not declare
 * them so DSH route defaults stay in effect.
 *
 * @param model - model returned by the gateway's `/v1/models`.
 * @returns projected DSH model entry.
 */
export function projectGatewayModel(model: GatewayModel): ProjectedModel {
  const efforts = model.reasoningEfforts
  const reasoningEfforts = efforts !== undefined && Object.keys(efforts).length > 0
    ? { ...efforts }
    : undefined
  const input = model.input === undefined
    ? undefined
    : [...new Set(model.input.filter((modality) => DSH_INPUT_MODALITY_SET.has(modality)))]
  return {
    id: model.id,
    name: model.name ?? model.id,
    ...(model.contextWindow === undefined ? {} : { contextWindow: model.contextWindow }),
    ...(model.maxTokens === undefined ? {} : { maxTokens: model.maxTokens }),
    ...(input === undefined || input.length === 0 ? {} : { input }),
    ...(reasoningEfforts === undefined ? {} : { reasoningEfforts }),
  }
}

function compareModelIds(left: ProjectedModel, right: ProjectedModel): number {
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0
}

/**
 * Flatten the gateway's provider grouping into one id-sorted model list.
 *
 * @param gateway - normalized gateway model set.
 * @returns projected models sorted by id.
 */
export function projectGatewayModels(gateway: GatewayModelSet): ProjectedModel[] {
  const models: ProjectedModel[] = []
  for (const provider of Object.keys(gateway.providers).sort()) {
    for (const model of gateway.providers[provider] ?? []) models.push(projectGatewayModel(model))
  }
  return models.sort(compareModelIds)
}

/**
 * Find the single bare-id model that the unchanged `agent-default-model`
 * (`provider: trae-agent`) still points at. Returns undefined when the
 * gateway's visible `/v1/models` list omits it (for example while it is hidden
 * or blocked). The gateway identifies the same entry as `trae-agent/<model>`.
 *
 * @param gateway - normalized gateway model set.
 * @returns the projected entry with the bare model id, if visible.
 */
export function findTraeDefaultModel(gateway: GatewayModelSet): ProjectedModel | undefined {
  const namespacedId = `${TRAE_PROVIDER}/${TRAE_DEFAULT_MODEL}`
  let found: GatewayModel | undefined
  for (const models of Object.values(gateway.providers)) {
    found = models.find((model) => model.id === namespacedId)
    if (found !== undefined) break
  }
  return found === undefined ? undefined : { ...projectGatewayModel(found), id: found.model }
}

/**
 * Project the single bare-id model that the unchanged `agent-default-model`
 * (`provider: trae-agent`) still points at. Throws when `/v1/models` omits it.
 *
 * @param gateway - normalized gateway model set.
 * @returns the projected entry with the bare model id.
 */
export function projectTraeDefaultModel(gateway: GatewayModelSet): ProjectedModel {
  const found = findTraeDefaultModel(gateway)
  if (found === undefined) {
    throw new Error(`网关模型列表缺少 ${TRAE_PROVIDER}/${TRAE_DEFAULT_MODEL}；无法生成 ${TRAE_PROVIDER} 默认模型`)
  }
  return found
}

/**
 * Render projected models as a YAML sequence without any outer indentation.
 *
 * @param models - projected model entries.
 * @returns YAML list text, or an empty string for an empty list.
 */
export function renderModelList(models: readonly ProjectedModel[]): string {
  if (models.length === 0) return ""
  return stringifyYaml(models, { lineWidth: 0 }).trimEnd()
}

function indentLines(text: string, indent: string): string {
  if (text === "") return ""
  return text.split("\n").map((line) => `${indent}${line}`).join("\n")
}

interface GeneratedBlockLocation {
  readonly lineStart: number
  readonly indent: string
  readonly endLineEndIndex: number
}

function locateGeneratedBlock(text: string, start: string, end: string): GeneratedBlockLocation {
  const startIndex = text.indexOf(start)
  if (startIndex === -1) throw new Error(`缺少生成标记：${start}`)
  if (text.indexOf(start, startIndex + start.length) !== -1) throw new Error(`生成标记重复：${start}`)
  const endIndex = text.indexOf(end, startIndex + start.length)
  if (endIndex === -1) throw new Error(`缺少生成结束标记：${end}`)
  if (text.indexOf(end, endIndex + end.length) !== -1) throw new Error(`生成结束标记重复：${end}`)

  const lineStart = text.lastIndexOf("\n", startIndex) + 1
  const indent = text.slice(lineStart, startIndex)
  if (indent.trim() !== "") throw new Error(`生成标记必须独占一行：${start}`)
  const startLineEnd = text.indexOf("\n", startIndex)
  const startLineEndIndex = startLineEnd === -1 ? text.length : startLineEnd
  if (text.slice(startIndex + start.length, startLineEndIndex).trim() !== "") {
    throw new Error(`生成标记后不能有内容：${start}`)
  }
  const endLineStart = text.lastIndexOf("\n", endIndex) + 1
  if (text.slice(endLineStart, endIndex).trim() !== "") {
    throw new Error(`生成结束标记必须独占一行：${end}`)
  }
  const endLineEnd = text.indexOf("\n", endIndex)
  const endLineEndIndex = endLineEnd === -1 ? text.length : endLineEnd
  if (text.slice(endIndex + end.length, endLineEndIndex).trim() !== "") {
    throw new Error(`生成结束标记后不能有内容：${end}`)
  }
  return { lineStart, indent, endLineEndIndex }
}

/**
 * Replace the lines strictly between a matched pair of generated markers,
 * leaving every byte outside those marker lines untouched.
 *
 * @param text - full `cordis.patch.yml` text.
 * @param start - opening marker line (without indentation).
 * @param end - closing marker line (without indentation).
 * @param models - models to render between the markers.
 * @returns updated patch text.
 */
export function replaceGeneratedBlock(
  text: string,
  start: string,
  end: string,
  models: readonly ProjectedModel[],
): string {
  const { lineStart, indent, endLineEndIndex } = locateGeneratedBlock(text, start, end)
  const body = indentLines(renderModelList(models), indent)
  const replacement = `${indent}${start}\n${body === "" ? "" : `${body}\n`}${indent}${end}`
  return text.slice(0, lineStart) + replacement + text.slice(endLineEndIndex)
}

/**
 * Rewrite both generated marker blocks in a profile patch from the gateway
 * catalog. When the Trae default model is hidden or blocked it is absent from
 * `/v1/models`; the existing `trae-agent` block is kept as-is so the unchanged
 * `agent-default-model` route keeps its entry while the rest of the catalog
 * still projects. Throws when a marker is missing or duplicated.
 *
 * @param currentText - current `cordis.patch.yml` text.
 * @param gateway - normalized gateway model set.
 * @returns new text and projected model lists.
 */
export function projectPatchText(currentText: string, gateway: GatewayModelSet): ProjectionResult {
  const models = projectGatewayModels(gateway)
  if (models.length === 0) throw new Error("网关 /v1/models 返回空模型列表，拒绝写入")
  const traeModel = findTraeDefaultModel(gateway)
  let text = replaceGeneratedBlock(currentText, GATEWAY_MODELS_START, GATEWAY_MODELS_END, models)
  if (traeModel === undefined) {
    locateGeneratedBlock(text, TRAE_MODEL_START, TRAE_MODEL_END)
  } else {
    text = replaceGeneratedBlock(text, TRAE_MODEL_START, TRAE_MODEL_END, [traeModel])
  }
  return { text, models, ...(traeModel === undefined ? {} : { traeModel }) }
}

/**
 * Extract a virtual key from plain text, `gateway-keys.json`, or a DSH
 * credentials document's `refs.MATTER_GATEWAY_KEY`. Errors never include file
 * contents or key values.
 *
 * @param text - file contents or a pure-text key.
 * @param sourceLabel - non-secret label used in diagnostics.
 * @returns trimmed virtual key.
 */
export function extractKeyFromText(text: string, sourceLabel: string): string {
  const trimmed = text.trim()
  if (trimmed === "") throw new Error(`${sourceLabel} 为空`)
  if (trimmed.startsWith("{")) {
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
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
      const chosen = active.find((entry) => entry.agent === "dsh") ?? active[0]
      if (chosen !== undefined) return chosen.key
      throw new Error(`${sourceLabel} 中没有可用的未吊销虚拟 key`)
    }
    throw new Error(`${sourceLabel} 缺少 key 字段或 keys 数组`)
  }
  if (trimmed.startsWith("refs:") || trimmed.includes("\nrefs:")) {
    let parsed: unknown
    try {
      parsed = parseYaml(trimmed)
    } catch {
      throw new Error(`${sourceLabel} 不是有效 YAML`)
    }
    if (
      isRecord(parsed)
      && isRecord(parsed.refs)
      && typeof parsed.refs.MATTER_GATEWAY_KEY === "string"
      && parsed.refs.MATTER_GATEWAY_KEY.trim() !== ""
    ) {
      return parsed.refs.MATTER_GATEWAY_KEY.trim()
    }
    throw new Error(`${sourceLabel} 中缺少 refs.MATTER_GATEWAY_KEY`)
  }
  if (trimmed.includes("\n")) throw new Error(`${sourceLabel} 不是可识别的 key 格式`)
  return trimmed
}

/** Options for resolving the gateway virtual key without exposing it. */
export interface ResolveKeyOptions {
  readonly env: Readonly<Record<string, string | undefined>>
  readonly keyFrom?: string
  readonly readFile?: (path: string) => string
}

/**
 * Resolve the virtual key from `--key-from` first, then
 * `MATTER_GATEWAY_KEY`. Read failures report only the path.
 *
 * @param options - environment and optional key file path.
 * @returns trimmed virtual key.
 */
export function resolveProjectKey(options: ResolveKeyOptions): string {
  if (options.keyFrom !== undefined) {
    const readFile = options.readFile ?? ((path: string) => readFileSync(path, "utf8"))
    let text: string
    try {
      text = readFile(options.keyFrom)
    } catch {
      throw new Error(`无法读取 key 文件 ${options.keyFrom}`)
    }
    return extractKeyFromText(text, `key 文件 ${options.keyFrom}`)
  }
  const envKey = options.env.MATTER_GATEWAY_KEY
  if (typeof envKey === "string" && envKey.trim() !== "") return envKey.trim()
  throw new Error("未提供网关虚拟 key：请设置 MATTER_GATEWAY_KEY 或使用 --key-from <文件>")
}

/** Parsed command-line options for the projector. */
export interface ProjectorCliOptions {
  readonly profile: string
  readonly patchPath?: string
  readonly gatewayUrl: string
  readonly keyFrom?: string
  readonly timeoutMs: number
  readonly check: boolean
}

/**
 * Parse projector command-line options.
 *
 * @param argv - arguments after the script path.
 * @param env - environment used for the default gateway URL.
 * @returns parsed options.
 */
export function parseProjectorArgs(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): ProjectorCliOptions {
  let profile = "desktop"
  let patchPath: string | undefined
  let gatewayUrl = env.MATTER_GATEWAY_URL?.trim() || "http://127.0.0.1:4320"
  let keyFrom: string | undefined
  let timeoutMs = 10_000
  let check = false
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
    } else if (arg === "--check") check = true
    else throw new Error(`未知参数：${arg}`)
  }
  return {
    profile,
    ...(patchPath === undefined ? {} : { patchPath }),
    gatewayUrl,
    ...(keyFrom === undefined ? {} : { keyFrom }),
    timeoutMs,
    check,
  }
}

function defaultPatchPath(profile: string, env: Readonly<Record<string, string | undefined>>): string {
  const dshHome = env.DSH_HOME?.trim() || join(homedir(), ".dsh")
  return join(dshHome, "profiles", profile, "cordis.patch.yml")
}

function formatTimestamp(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, "0")
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`
    + `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

function backupPathFor(patchPath: string, timestamp: string): string {
  const base = `${patchPath}.bak-gateway-${timestamp}`
  if (!existsSync(base)) return base
  for (let suffix = 1; suffix < 1000; suffix += 1) {
    const candidate = `${base}-${suffix}`
    if (!existsSync(candidate)) return candidate
  }
  throw new Error(`无法为 ${patchPath} 找到可用的备份路径`)
}

/** Options accepted by {@link runCli}; injection points keep tests offline. */
export interface RunCliOptions {
  readonly argv: readonly string[]
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly fetchImpl?: typeof fetch
  readonly now?: () => Date
  readonly writeStdout?: (text: string) => void
  readonly writeStderr?: (text: string) => void
}

const USAGE = [
  "用法: tsx scripts/llm-gateway-dsh-project.ts [选项]",
  "",
  "选项:",
  "  --profile <name>      DSH profile 名（默认 desktop；只用 desktop/web）",
  "  --patch <path>        直接指定 cordis.patch.yml（覆盖 --profile 推导路径）",
  "  --gateway <url>       网关地址（默认 MATTER_GATEWAY_URL 或 http://127.0.0.1:4320）",
  "  --key-from <file>     虚拟 key 文件（纯文本、gateway-keys.json 或 .credentials.yaml；优先于环境变量）",
  "  --timeout-ms <ms>     网关请求超时（默认 10000）",
  "  --check               只检查是否最新；不一致时退出码 1，不写文件",
  "  --help                显示帮助",
  "",
  "key 也可来自环境变量 MATTER_GATEWAY_KEY；脚本不打印 key，只改写生成标记块。",
].join("\n")

/**
 * Run the projector CLI and return the intended process exit code.
 *
 * @param options - CLI arguments, environment, and test injection points.
 * @returns 0 on success/up-to-date, 1 when `--check` finds a stale profile, 2 on errors.
 */
export async function runCli(options: RunCliOptions): Promise<number> {
  const env = options.env ?? process.env
  const writeStdout = options.writeStdout ?? ((text: string) => process.stdout.write(`${text}\n`))
  const writeStderr = options.writeStderr ?? ((text: string) => process.stderr.write(`${text}\n`))
  const rawArgs = options.argv
  try {
    if (rawArgs.includes("--help") || rawArgs.includes("-h")) {
      writeStdout(USAGE)
      return 0
    }
    const cli = parseProjectorArgs(rawArgs, env)
    const patchPath = cli.patchPath ?? defaultPatchPath(cli.profile, env)
    let currentText: string
    try {
      currentText = readFileSync(patchPath, "utf8")
    } catch {
      throw new Error(`无法读取 DSH patch 文件 ${patchPath}`)
    }
    const key = resolveProjectKey({
      env,
      ...(cli.keyFrom === undefined ? {} : { keyFrom: cli.keyFrom }),
    })
    const gateway = await fetchGatewayModels({
      gatewayUrl: cli.gatewayUrl,
      key,
      timeoutMs: cli.timeoutMs,
      ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
    })
    const result = projectPatchText(currentText, gateway)
    const upToDate = result.text === currentText
    if (cli.check) {
      if (upToDate) {
        writeStdout(`已是最新: ${patchPath}（${result.models.length} 个网关模型）`)
        return 0
      }
      writeStdout(`已过期: ${patchPath}（网关 ${result.models.length} 个模型；运行 pnpm run project:llm-gateway-dsh -- --profile ${cli.profile} 写入）`)
      return 1
    }
    if (upToDate) {
      writeStdout(`已是最新: ${patchPath}（未改动）`)
      return 0
    }
    const timestamp = formatTimestamp((options.now ?? (() => new Date()))())
    const backupPath = backupPathFor(patchPath, timestamp)
    const mode = statSync(patchPath).mode & 0o777
    copyFileSync(patchPath, backupPath)
    chmodSync(backupPath, 0o600)
    const temporaryPath = `${patchPath}.tmp-gateway-${process.pid}`
    writeFileSync(temporaryPath, result.text, { encoding: "utf8", mode })
    chmodSync(temporaryPath, mode)
    renameSync(temporaryPath, patchPath)
    writeStdout(`已更新: ${patchPath}（${result.models.length} 个模型；备份 ${backupPath}）`)
    return 0
  } catch (error) {
    const message = error instanceof Error ? redactSecrets(error.message) : "未知错误"
    writeStderr(`投影失败：${message}`)
    return 2
  }
}

const entryPoint = process.argv[1]
if (entryPoint !== undefined && import.meta.url === pathToFileURL(entryPoint).href) {
  void runCli({ argv: process.argv.slice(2) }).then((code) => {
    process.exitCode = code
  })
}
