/**
 * Trae CN bridge credential.
 *
 * The Trae extension writes a short-lived IDE token beside the IDE data. The
 * token is accepted only while its JWT `exp` is in the future; no refresh is
 * attempted here.
 *
 * @module @matter/llm-agent-trae/credential
 */

import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { AgentCredentialSource } from "@matter/llm-agent"

/** One Trae bridge token. */
export interface TraeCredential {
  /** Runtime token used in all three token headers. */
  readonly token: string
  /** Optional IDE machine id. */
  readonly machineId?: string
  /** Optional IDE device id. */
  readonly deviceId?: string
}

/** Parsed JWT expiry facts without signature verification. */
export interface TraeTokenState {
  /** Whether the token has expired. */
  readonly expired: boolean
  /** Expiry as Unix seconds. */
  readonly exp?: number
  /** Whole days left, when known. */
  readonly daysLeft?: number
}

/** Options for one Trae credential store. */
export interface TraeCredentialStoreOptions {
  /** Trae home; defaults to `TRAE_HOME` or `~/.trae-cn`. */
  readonly home?: string
  /** Environment override, mainly for tests. */
  readonly env?: Readonly<Record<string, string | undefined>>
}

/** Read the Trae IDE bridge token. */
export class TraeCredentialStore {
  /** Trae home directory. */
  readonly home: string
  private readonly env: Readonly<Record<string, string | undefined>>

  /**
   * @param options - home and environment overrides.
   */
  constructor(options: TraeCredentialStoreOptions = {}) {
    this.env = options.env ?? process.env
    this.home = options.home ?? this.env.TRAE_HOME ?? join(homedir(), ".trae-cn")
  }

  /** Agent credential source used by preflight. */
  source(): AgentCredentialSource {
    return {
      kind: "bridge",
      freshness: "per-call",
      deployment: "Trae IDE token bridge",
      resolve: async () => {
        const credential = this.load()
        if (credential === undefined) return undefined
        const state = inspectToken(credential.token)
        return {
          value: credential.token,
          ...(state.exp === undefined ? {} : { expiresAt: new Date(state.exp * 1000).toISOString() }),
        }
      },
    }
  }

  /** Read the current token from the environment or bridge file. */
  load(): TraeCredential | undefined {
    const explicit = this.env.TRAE_IDE_TOKEN?.trim()
    if (explicit !== undefined && explicit !== "" && !inspectToken(explicit).expired) {
      return { token: explicit }
    }
    const file = join(this.home, "trae-ide-token.json")
    if (!existsSync(file)) return undefined
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>
      const token = typeof parsed.token === "string" ? parsed.token.trim() : ""
      if (token === "" || inspectToken(token).expired) return undefined
      return {
        token,
        ...(typeof parsed.machineId === "string" ? { machineId: parsed.machineId } : {}),
        ...(typeof parsed.deviceId === "string" ? { deviceId: parsed.deviceId } : {}),
      }
    } catch {
      return undefined
    }
  }
}

/** Read JWT `exp` without verifying the signature. */
export function inspectToken(token: string): TraeTokenState {
  try {
    const segments = token.split(".")
    if (segments.length < 2) return { expired: false }
    const payload = JSON.parse(Buffer.from(segments[1], "base64url").toString("utf8")) as Record<string, unknown>
    const exp = Number(payload.exp)
    if (!Number.isFinite(exp)) return { expired: false }
    const left = exp * 1000 - Date.now()
    return { expired: left <= 0, exp, daysLeft: Math.floor(left / 86_400_000) }
  } catch {
    return { expired: false }
  }
}
