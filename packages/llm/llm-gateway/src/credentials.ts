/**
 * Credential resolution for standard providers. Values come from environment
 * variables, the gateway's 0600 `credentials.json`, an optional macOS Keychain
 * reference, and local CLI login state. Keys are never written to logs or
 * responses; callers receive an undefined value or a short preflight status.
 *
 * @module @matter/llm-gateway/credentials
 */

import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { resolveCommandCodeKey } from "./commandcode-key.ts"
import { resolveOpenCodeKey } from "./opencode-key.ts"
import { isOwnerOnlyFile, readJsonIfExists } from "./atomic.ts"
import type { ProviderConfig, GatewayProviderId } from "./config.ts"
import { providerKind } from "./config.ts"
import { safeMessage, type Logger } from "./logs.ts"

/** Environment map, defaulting to `process.env`. */
export type EnvMap = Readonly<Record<string, string | undefined>>

/** Result of a credential preflight. */
export interface CredentialPreflight {
  readonly status: "ready" | "missing" | "invalid"
  /** Which source answered; never the value. */
  readonly source?: string
  /** Short safe reason when missing or invalid. */
  readonly reason?: string
}

/** Injectable credential resolution options. */
export interface CredentialResolverOptions {
  /** Environment map; defaults to `process.env`. */
  readonly env?: EnvMap
  /** Home directory override for local state; defaults to `homedir()`. */
  readonly homeDir?: string
  /** Gateway data directory holding optional `credentials.json`. */
  readonly dataDir?: string
  /** Whether local CLI login state (OpenCode DB, Command Code auth.json) may be read. */
  readonly useLocalCliCredentials?: boolean
  /** Custom Keychain reader; defaults to `/usr/bin/security`. */
  readonly readKeychain?: (service: string, account: string) => string | undefined
  /** Optional logger for permission warnings. */
  readonly logger?: Logger
}

/** Default keychain service name. */
export const DEFAULT_KEYCHAIN_SERVICE = "matter-llm-gateway"

function defaultReadKeychain(service: string, account: string): string | undefined {
  try {
    const result = execFileSync("security", ["find-generic-password", "-s", service, "-a", account, "-w"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2_000,
    })
    const value = result.trim()
    return value === "" ? undefined : value
  } catch {
    return undefined
  }
}

/** Resolve keys for standard and WorkBuddy providers. */
export class CredentialResolver {
  private readonly env: EnvMap
  private readonly homeDir: string
  private readonly dataDir: string | undefined
  private readonly localCli: boolean
  private readonly keychain: (service: string, account: string) => string | undefined
  private readonly logger: Logger | undefined

  constructor(options: CredentialResolverOptions = {}) {
    this.env = options.env ?? process.env
    this.homeDir = options.homeDir ?? homedir()
    this.dataDir = options.dataDir
    this.localCli = options.useLocalCliCredentials !== false
    this.keychain = options.readKeychain ?? defaultReadKeychain
    this.logger = options.logger
  }

  private envValue(names: readonly string[]): string | undefined {
    for (const name of names) {
      const value = this.env[name]
      if (typeof value === "string" && value.trim() !== "") return value.trim()
    }
    return undefined
  }

  private credentialsFileValue(names: readonly string[]): string | undefined {
    if (this.dataDir === undefined) return undefined
    const path = join(this.dataDir, "credentials.json")
    if (!existsSync(path)) return undefined
    if (!isOwnerOnlyFile(path)) {
      this.logger?.warn(`credentials.json ignored: file permissions must be 0600 (${path})`)
      return undefined
    }
    const raw = readJsonIfExists(path)
    if (raw === null || typeof raw !== "object") return undefined
    const keys = (raw as { keys?: unknown }).keys
    const table = keys !== null && typeof keys === "object" && !Array.isArray(keys)
      ? keys as Record<string, unknown>
      : raw as Record<string, unknown>
    for (const name of names) {
      const value = table[name]
      if (typeof value === "string" && value.trim() !== "") return value.trim()
    }
    return undefined
  }

  private keychainValue(config: ProviderConfig, names: readonly string[]): string | undefined {
    if (config.keychain === undefined || names.length === 0) return undefined
    const service = config.keychain.service ?? DEFAULT_KEYCHAIN_SERVICE
    const account = config.keychain.account ?? names[0]
    if (account === undefined) return undefined
    return this.keychain(service, account)
  }

  private localCliValue(provider: GatewayProviderId, config: ProviderConfig): string | undefined {
    if (!this.localCli) return undefined
    if (provider === "opencode-go") return resolveOpenCodeKey()
    if (provider === "commandcode") {
      if (config.authFile !== undefined) {
        const raw = readJsonIfExists(config.authFile)
        const apiKey = raw !== null && typeof raw === "object" ? (raw as { apiKey?: unknown }).apiKey : undefined
        return typeof apiKey === "string" && apiKey.trim() !== "" ? apiKey.trim() : undefined
      }
      return resolveCommandCodeKey()
    }
    return undefined
  }

  /**
   * Resolve the API key for one standard/WorkBuddy provider without throwing.
   * @param provider - provider id.
   * @param config - provider configuration.
   * @param options - resolution trace for preflight.
   */
  resolveStandardKeyDetailed(
    provider: GatewayProviderId,
    config: ProviderConfig,
  ): { readonly key?: string; readonly source?: string; readonly problem?: string } {
    if (providerKind(provider) === "agent" && provider !== "workbuddy-agent") {
      return { problem: "local login state is resolved by the upstream adapter" }
    }
    const names = config.apiKeyEnv ?? []
    try {
      const fromEnv = this.envValue(names)
      if (fromEnv !== undefined) return { key: fromEnv, source: "env" }
      const fromFile = this.credentialsFileValue(names)
      if (fromFile !== undefined) return { key: fromFile, source: "credentials.json" }
      const fromKeychain = this.keychainValue(config, names)
      if (fromKeychain !== undefined) return { key: fromKeychain, source: "keychain" }
      const fromLocal = this.localCliValue(provider, config)
      if (fromLocal !== undefined) return { key: fromLocal, source: "local-cli" }
      return { problem: names.length === 0 ? "apiKeyEnv is not configured" : `missing environment variable ${names.join(" / ")}` }
    } catch (error) {
      return { problem: safeMessage(error, 120) }
    }
  }

  /** Resolve the API key or undefined. */
  async resolveStandardKey(provider: GatewayProviderId, config: ProviderConfig): Promise<string | undefined> {
    return this.resolveStandardKeyDetailed(provider, config).key
  }

  /**
   * Resolve a literal credential reference (environment variable, then
   * `$dataDir/credentials.json`). Used by balance adapters whose reference
   * name is fixed by `@matter/llm-balance`; never logs the value.
   */
  resolveCredentialReference(reference: string): string | undefined {
    try {
      const fromEnv = this.envValue([reference])
      if (fromEnv !== undefined) return fromEnv
      const fromFile = this.credentialsFileValue([reference])
      if (fromFile !== undefined) return fromFile
      if (reference === "AMR_CONTROL_KEY") return this.amrControlKeyFromLocal()
      return undefined
    } catch {
      return undefined
    }
  }

  /** Local AMR (OpenDesign / vela) login state: `profiles.<name>.controlKey`, prod first. */
  private amrControlKeyFromLocal(): string | undefined {
    if (!this.localCli) return undefined
    const raw = readJsonIfExists(this.homePath(".amr", "config.json"))
    if (raw === null || typeof raw !== "object") return undefined
    const profiles = (raw as { profiles?: unknown }).profiles
    if (profiles === null || typeof profiles !== "object" || Array.isArray(profiles)) return undefined
    const table = profiles as Record<string, unknown>
    const names = ["prod", ...Object.keys(table).filter((name) => name !== "prod")]
    for (const name of names) {
      const entry = table[name]
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue
      const key = (entry as { controlKey?: unknown }).controlKey
      if (typeof key === "string" && key.trim() !== "") return key.trim()
    }
    return undefined
  }

  /** Preflight status for a standard/WorkBuddy provider. */
  preflightStandard(provider: GatewayProviderId, config: ProviderConfig): CredentialPreflight {
    const result = this.resolveStandardKeyDetailed(provider, config)
    if (result.key !== undefined) return { status: "ready", ...(result.source === undefined ? {} : { source: result.source }) }
    if (result.problem?.includes("missing environment variable") === true || result.problem === "apiKeyEnv is not configured") {
      return { status: "missing", ...(result.problem === undefined ? {} : { reason: result.problem }) }
    }
    return { status: "invalid", ...(result.problem === undefined ? {} : { reason: result.problem }) }
  }

  /** Home directory used for local state paths. */
  get home(): string {
    return this.homeDir
  }

  /** Read a local JSON credential file without logging its contents. */
  readLocalJson(path: string): unknown {
    return readJsonIfExists(path)
  }

  /** Read text from an environment variable. */
  envOf(name: string): string | undefined {
    return this.env[name]
  }

  /** Resolve a default relative path against the configured home. */
  homePath(...segments: readonly string[]): string {
    return join(this.homeDir, ...segments)
  }

  /** Default home directory helper for callers without an injected resolver. */
  static defaultHome(): string {
    return homedir()
  }

  /** Read the first non-empty value among environment names. */
  readEnv(names: readonly string[]): string | undefined {
    return this.envValue(names)
  }

  /** Read a raw file as UTF-8. */
  readFile(path: string): string | undefined {
    try {
      return readFileSync(path, "utf8")
    } catch {
      return undefined
    }
  }
}
