/**
 * Pure option resolution, process arguments and token-URL extraction for the
 * DSH Web launcher plugin.
 *
 * @module @matter/oc-dsh-web/core
 */

/** User options from `opencode.json(c)` plugin options. */
export interface DshWebOptions {
  /** DSH Electron application executable. */
  readonly dshApp?: string
  /** DSH CLI entrypoint inside the application bundle. */
  readonly dshBin?: string
  /** DSH home directory; omitted inherits the login-shell environment. */
  readonly dshHome?: string
  /** Port to bind; 0 lets the OS choose. */
  readonly port?: number | string
  /** Start DSH Web automatically when the window loads. */
  readonly autoStart?: boolean
  /** Open the tokenized URL automatically when a session is routed. */
  readonly autoOpen?: boolean
  /** Whitelist-sync the Desktop profile into the Web profile before starting. */
  readonly syncProfile?: boolean
  /** Optional profile sync script run before DSH Web starts. */
  readonly syncScript?: string
  /** Extra arguments appended to `dsh web`. */
  readonly extraArgs?: readonly string[]
  /** Extra environment values merged into the child environment. */
  readonly env?: Readonly<Record<string, string>>
}

/** Resolved launcher settings. */
export interface ResolvedDshWebOptions {
  readonly dshApp: string
  readonly dshBin: string
  readonly dshHome?: string
  readonly port: number
  readonly autoStart: boolean
  readonly autoOpen: boolean
  readonly syncProfile: boolean
  readonly syncScript?: string
  readonly extraArgs: readonly string[]
  readonly env: Readonly<Record<string, string>>
}

/** Default executable path for this machine. */
export const DEFAULT_DSH_APP = "/Users/dylan/AItools/apps/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness"
/** Default CLI entrypoint inside the application bundle. */
export const DEFAULT_DSH_BIN = "/Users/dylan/AItools/apps/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js"

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function stringOf(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined
}

function stringRecord(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {}
  const out: Record<string, string> = {}
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") out[key] = item
  }
  return out
}

function binFor(app: string): string {
  const suffix = "/Contents/MacOS/"
  const index = app.lastIndexOf(suffix)
  if (index === -1) return DEFAULT_DSH_BIN
  const bundle = app.slice(0, index)
  return `${bundle}/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js`
}

/** Resolve raw plugin options into safe launcher settings. */
export function normalizeOptions(raw: unknown): ResolvedDshWebOptions {
  const record = isRecord(raw) ? raw : {}
  const dshApp = stringOf(record["dshApp"]) ?? DEFAULT_DSH_APP
  const dshBin = stringOf(record["dshBin"]) ?? binFor(dshApp)
  const rawPort = record["port"]
  const parsedPort =
    typeof rawPort === "number" ? rawPort : typeof rawPort === "string" && rawPort.trim() !== "" ? Number(rawPort) : 0
  const port = Number.isInteger(parsedPort) && parsedPort >= 0 && parsedPort <= 65535 ? parsedPort : 0
  const extraArgs = Array.isArray(record["extraArgs"])
    ? record["extraArgs"].filter((item): item is string => typeof item === "string")
    : []
  const dshHome = stringOf(record["dshHome"])
  const syncScript = stringOf(record["syncScript"])
  return {
    dshApp,
    dshBin,
    ...(dshHome === undefined ? {} : { dshHome }),
    port,
    autoStart: record["autoStart"] !== false,
    autoOpen: record["autoOpen"] !== false,
    syncProfile: record["syncProfile"] !== false,
    ...(syncScript === undefined ? {} : { syncScript }),
    extraArgs,
    env: stringRecord(record["env"]),
  }
}

/** Arguments for starting the DSH Web app through Electron Node mode. */
export function dshWebArgs(options: ResolvedDshWebOptions): string[] {
  return [options.dshBin, "web", "--no-open", "--port", String(options.port), ...options.extraArgs]
}

/** Environment overrides for child processes; the host supplies the base environment. */
export function childEnv(options: ResolvedDshWebOptions, extra: Record<string, string> = {}): Record<string, string> {
  return {
    ...options.env,
    ...extra,
    ELECTRON_RUN_AS_NODE: "1",
    ...(options.dshHome === undefined ? {} : { DSH_HOME: options.dshHome }),
  }
}

/** Remove terminal escape sequences before scanning process output. */
export function stripAnsi(text: string): string {
  return text.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
}

const TOKEN_URL = /https?:\/\/[^\s"'<>]+[?&]token=[^\s"'<>]+/

/** Extract the first tokenized DSH Web entry URL from a line or chunk buffer. */
export function extractTokenUrl(text: string): string | null {
  const match = TOKEN_URL.exec(stripAnsi(text))
  if (match === null) return null
  // Strip common trailing punctuation from log lines.
  const candidate = match[0].replace(/[),.;]+$/, "")
  return /^https?:\/\/[^/\s]+\/[^\s]*$/.test(candidate) ? candidate : null
}

/** Derive the login-free root URL from one tokenized URL. */
export function baseUrlOf(tokenUrl: string): string | null {
  let work = tokenUrl
  let fragment = ""
  const hashIndex = work.indexOf("#")
  if (hashIndex !== -1) {
    fragment = work.slice(hashIndex)
    work = work.slice(0, hashIndex)
  }
  let query = ""
  const queryIndex = work.indexOf("?")
  if (queryIndex !== -1) {
    query = work.slice(queryIndex + 1)
    work = work.slice(0, queryIndex)
  }
  const authority = /^(https?:\/\/[^/\s]+)/.exec(work)?.[1]
  if (authority === undefined) return null
  const path = work.slice(authority.length)
  if (path === "") work = `${authority}/`
  const kept = query.split("&").filter(part => part !== "" && part.split("=")[0] !== "token")
  return `${work}${kept.length > 0 ? `?${kept.join("&")}` : ""}${fragment}`
}
