/**
 * Connection configuration for the Matter server part.
 *
 * Options come from the plugin entry in `opencode.json(c)` (`options.url`,
 * `options.tokenEnv`). Environment variables are the fallback source for the
 * URL and the only source for the personal access token; the token is read on
 * each call so rotating or revoking it applies without reloading.
 *
 * @module @matter/oc-matter/config
 */

/** Resolved connection settings for one call. */
export interface MatterConnectionConfig {
  /** Normalized HTTP(S) origin, when configured and valid. */
  readonly baseUrl?: string
  /** Environment variable holding the personally issued bearer token. */
  readonly tokenEnv: string
  /** Current token value, when present. */
  readonly token?: string
  /** Raw URL value before normalization, for diagnostics. */
  readonly rawUrl?: string
  /** Whether a URL and a token are both present and the URL is valid. */
  readonly configured: boolean
  /** Why the configuration is incomplete or invalid, when it is. */
  readonly problem?: string
  /** Machine-readable configuration problem. */
  readonly problemKind?: "missing-url" | "invalid-url" | "missing-token"
}

/** Environment shape the resolver reads. */
export type MatterEnv = Readonly<Record<string, string | undefined>>

const DEFAULT_TOKEN_ENV = "MATTER_TOKEN"
const DEFAULT_URL_ENV = "MATTER_URL"

/** Read a string option from the plugin options record. */
function optionString(options: unknown, key: string): string {
  if (typeof options !== "object" || options === null) return ""
  const value = (options as Record<string, unknown>)[key]
  return typeof value === "string" ? value.trim() : ""
}

/** Validate and normalize one HTTP(S) service origin. */
export function normalizeBaseUrl(value: string): string | undefined {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return undefined
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined
  if (url.hostname === "") return undefined
  // Keep the origin and any explicit path prefix, without a trailing slash.
  return `${url.origin}${url.pathname}`.replace(/\/+$/, "")
}

/**
 * Resolve the current connection settings.
 * @param options - plugin options from OpenCode.
 * @param env - environment variables, defaulting to `process.env`.
 */
export function resolveConfig(options: unknown, env: MatterEnv = process.env): MatterConnectionConfig {
  const optionUrl = optionString(options, "url")
  const rawUrl = optionUrl || (env[DEFAULT_URL_ENV] ?? "").trim()
  const tokenEnv = optionString(options, "tokenEnv") || DEFAULT_TOKEN_ENV
  const tokenValue = (env[tokenEnv] ?? "").trim()
  const token = tokenValue === "" ? undefined : tokenValue
  if (rawUrl === "") {
    return {
      ...(token === undefined ? {} : { token }),
      tokenEnv,
      configured: false,
      problemKind: "missing-url",
      problem: `Matter server URL is not configured. Set plugins[].options.url or ${DEFAULT_URL_ENV}.`,
    }
  }
  const baseUrl = normalizeBaseUrl(rawUrl)
  if (baseUrl === undefined) {
    return {
      ...(token === undefined ? {} : { token }),
      tokenEnv,
      rawUrl,
      configured: false,
      problemKind: "invalid-url",
      problem: `Matter server URL must be an HTTP(S) origin: ${rawUrl}`,
    }
  }
  if (token === undefined) {
    return {
      baseUrl,
      rawUrl,
      tokenEnv,
      configured: false,
      problemKind: "missing-token",
      problem: `Matter personal token is missing. Set the ${tokenEnv} environment variable before starting OpenCode.`,
    }
  }
  return { baseUrl, rawUrl, tokenEnv, token, configured: true }
}
