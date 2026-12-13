/**
 * WorkBuddy engine credential.
 *
 * WorkBuddy shares its inference key with the existing WorkBuddy route. The
 * host may inject the key from `ctx.credentials`; the environment variables
 * are the fallback for standalone runs.
 *
 * @module @matter/llm-agent-workbuddy/credential
 */

import type { AgentCredentialSource } from "@matter/llm-agent"

/** Credential reference names, in lookup order. */
export const WORKBUDDY_CREDENTIAL_REFS = ["CODEBUDDY_API_KEY", "WORKBUDDY_API_KEY"] as const

/** Options for one WorkBuddy credential source. */
export interface WorkBuddyCredentialOptions {
  /** Explicit key, normally injected from the host credential seam. */
  readonly apiKey?: string
  /** Resolve the key lazily; called once per preflight/request. */
  readonly resolveCredential?: () => Promise<string | undefined> | string | undefined
  /** Environment override for tests. */
  readonly env?: Readonly<Record<string, string | undefined>>
}

/** Resolve one key from an explicit value, resolver, or environment. */
export class WorkBuddyCredentialStore {
  private readonly options: WorkBuddyCredentialOptions
  private readonly env: Readonly<Record<string, string | undefined>>

  /**
   * @param options - explicit key, resolver, and environment.
   */
  constructor(options: WorkBuddyCredentialOptions = {}) {
    this.options = options
    this.env = options.env ?? process.env
  }

  /** Agent credential source used by preflight. */
  source(): AgentCredentialSource {
    return {
      kind: "engine-seam",
      freshness: "per-call",
      resolve: async () => {
        const value = await this.load()
        return value === undefined ? undefined : { value }
      },
    }
  }

  /** Read the current key without logging it. */
  async load(): Promise<string | undefined> {
    const explicit = this.options.apiKey?.trim()
    if (explicit !== undefined && explicit !== "") return explicit
    const resolved = await this.options.resolveCredential?.()
    if (resolved !== undefined && resolved.trim() !== "") return resolved.trim()
    for (const name of WORKBUDDY_CREDENTIAL_REFS) {
      const value = this.env[name]?.trim()
      if (value !== undefined && value !== "") return value
    }
    return undefined
  }
}
