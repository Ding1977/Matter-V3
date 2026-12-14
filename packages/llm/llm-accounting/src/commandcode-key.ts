/**
 * Resolve a Command Code Provider API key from the environment or the CLI's
 * `~/.commandcode/auth.json`. The CLI and the API share one key, so the stored
 * file is the second source when no environment variable is set.
 *
 * @module @matter/llm-accounting/commandcode-key
 */

import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

/** Environment names the CLI and docs use, checked in order. */
export const COMMANDCODE_KEY_ENV = ["COMMAND_CODE_API_KEY", "COMMANDCODE_API_KEY"] as const

/**
 * Read the active key from `~/.commandcode/auth.json`.
 * @param home - home directory to read from.
 * @returns the stored key, or `undefined` when the file or field is absent.
 */
function readStoredKey(home: string): string | undefined {
  const path = join(home, ".commandcode", "auth.json")
  if (!existsSync(path)) return undefined
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { readonly apiKey?: unknown }
    if (typeof parsed.apiKey === "string" && parsed.apiKey.length > 0) return parsed.apiKey
  } catch {
    // An unreadable credential file means no key; callers report the gap.
  }
  return undefined
}

/**
 * @param envNames - environment variables checked first, in order.
 * @returns the key, or `undefined` when neither the environment nor the CLI
 *   credential file has one.
 */
export function resolveCommandCodeKey(
  envNames: readonly string[] = COMMANDCODE_KEY_ENV,
): string | undefined {
  for (const name of envNames) {
    const value = process.env[name]
    if (value !== undefined && value.length > 0) return value
  }
  return readStoredKey(process.env.HOME ?? "")
}
