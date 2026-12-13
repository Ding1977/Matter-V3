/**
 * Local Qoder login state.
 *
 * The CLI writes an AES-128-CBC encrypted user record beside a machine id.
 * The record is reread on every call so a fresh login or renewal reaches the
 * next request without restarting the host.
 *
 * @module @matter/llm-agent-qoder/credential
 */

import { createDecipheriv } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { AgentCredentialSource } from "@matter/llm-agent"

/** One decrypted Qoder login record. */
export interface QoderCredential {
  /** Qoder user id sent as `Cosy-User` and used as the account identity. */
  readonly userID: string
  /** Opaque OAuth token used for COSY info and quota Bearer auth. */
  readonly token: string
  /** Display name, when the record carries one. */
  readonly name?: string
  /** Email, when the record carries one. */
  readonly email?: string
  /** Machine id used as the AES key material and machine headers. */
  readonly machineID: string
}

/** Options for one local credential store. */
export interface QoderCredentialStoreOptions {
  /** CLI config directory; defaults to `~/.qoder-cn`. */
  readonly configDir?: string
  /** Home directory override for tests. */
  readonly homeDir?: string
}

/** Reads and decrypts the local Qoder CLI login record. */
export class QoderCredentialStore {
  /** Directory that owns `.auth/user` and `.auth/machine_id`. */
  readonly configDir: string

  /**
   * @param options - config directory or home directory override.
   */
  constructor(options: QoderCredentialStoreOptions = {}) {
    this.configDir = options.configDir ?? join(options.homeDir ?? homedir(), ".qoder-cn")
  }

  /** Agent credential source used by preflight; rereads the record every call. */
  source(): AgentCredentialSource {
    return {
      kind: "local-client-state",
      freshness: "per-call",
      deployment: "Qoder CLI login",
      resolve: async () => {
        const credential = this.load()
        return credential === undefined
          ? undefined
          : { value: credential.token, accountId: credential.userID }
      },
    }
  }

  /**
   * Read and decrypt the current login record.
   * @returns the credential, or undefined when the record is absent or unreadable.
   */
  load(): QoderCredential | undefined {
    const authDir = join(this.configDir, ".auth")
    const userFile = join(authDir, "user")
    const machineFile = join(authDir, "machine_id")
    if (!existsSync(userFile) || !existsSync(machineFile)) return undefined
    try {
      const machineID = readFileSync(machineFile, "utf8").trim()
      if (machineID.length < 16) return undefined
      const encrypted = Buffer.from(readFileSync(userFile, "utf8").trim(), "base64")
      const key = Buffer.from(machineID.slice(0, 16), "utf8")
      const decipher = createDecipheriv("aes-128-cbc", key, key)
      const plain = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8")
      const record = JSON.parse(plain) as Record<string, unknown>
      const userID = stringOf(record.uid)
      const token = stringOf(record.security_oauth_token) ?? stringOf(record.access_token)
      if (userID === undefined || token === undefined) return undefined
      return {
        userID,
        token,
        machineID,
        ...(stringOf(record.name) === undefined ? {} : { name: stringOf(record.name) }),
        ...(stringOf(record.email) === undefined ? {} : { email: stringOf(record.email) }),
      }
    } catch {
      return undefined
    }
  }
}

function stringOf(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined
}
