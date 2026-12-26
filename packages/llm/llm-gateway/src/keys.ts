/**
 * Virtual key store (`gateway-keys.json`, 0600 atomic write). Every `/v1/*`
 * request requires a live key; `allow` is an explicit model allowlist with
 * `*` (all), `provider/*` (namespace prefix), exact ids, or `[]` (deny all).
 *
 * @module @matter/llm-gateway/keys
 */

import { randomBytes, timingSafeEqual } from "node:crypto"
import { readJsonIfExists, writeJsonAtomic } from "./atomic.ts"

/** Stored virtual key record. */
export interface VirtualKeyRecord {
  /** Stable key id used in usage logs. */
  readonly id: string
  /** Plaintext secret; returned only in the issue response. */
  readonly key: string
  /** Consumer identity written into usage rows. */
  readonly agent: string
  /** Free-form label. */
  readonly label: string
  /** ISO issue time. */
  readonly createdAt: string
  /** Explicit model allowlist. */
  readonly allow: readonly string[]
  /** ISO revoke time for soft deletes. */
  readonly revokedAt?: string
}

/** On-disk key store shape. */
export interface GatewayKeyStore {
  readonly version: 1
  readonly keys: readonly VirtualKeyRecord[]
}

/** Public, redacted key view. */
export interface PublicKeyRecord {
  readonly id: string
  readonly agent: string
  readonly label: string
  readonly createdAt: string
  readonly allow: readonly string[]
  readonly revokedAt?: string
  readonly keyHint: string
}

/** Result of verifying one request's bearer credential. */
export type KeyVerification =
  | { readonly ok: true; readonly record: VirtualKeyRecord; readonly enforced: true }
  | { readonly ok: false; readonly status: 401; readonly code: "missing_key" | "invalid_key"; readonly enforced: true }

/** Validate an explicit allowlist array. Throws on invalid shapes. */
export function validateAllow(allow: unknown): string[] {
  if (!Array.isArray(allow)) {
    throw new Error('allow must be an explicit array of model patterns (use ["*"] for all models, [] to deny all)')
  }
  const out: string[] = []
  for (const raw of allow) {
    if (typeof raw !== "string") throw new Error("allow entries must be strings")
    const pattern = raw.trim()
    if (pattern === "") throw new Error("allow entries must not be empty")
    if (pattern.includes("*") && (!pattern.endsWith("*") || pattern.slice(0, -1).includes("*"))) {
      throw new Error(`allow pattern ${JSON.stringify(pattern)} may only use a trailing *`)
    }
    out.push(pattern)
  }
  return out
}

/**
 * Whether one key record may access one namespaced model id.
 * @param record - key record, or undefined for an unauthenticated request.
 * @param modelId - `<provider>/<model>` id.
 */
export function isModelAllowed(record: Pick<VirtualKeyRecord, "allow"> | undefined, modelId: string): boolean {
  if (record === undefined || !Array.isArray(record.allow)) return false
  if (record.allow.length === 0) return false
  const id = String(modelId ?? "")
  for (const raw of record.allow) {
    const pattern = String(raw ?? "").trim()
    if (pattern === "") continue
    if (pattern === "*") return true
    if (pattern.endsWith("*")) {
      if (id.startsWith(pattern.slice(0, -1))) return true
    } else if (pattern === id) {
      return true
    }
  }
  return false
}

/** Extract the bearer token from Authorization, case-insensitively. */
export function bearerOf(headers: Readonly<Record<string, string | string[] | undefined>>): string | undefined {
  const rawHeader = headers.authorization ?? headers.Authorization
  const raw = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader
  if (typeof raw !== "string") return undefined
  const match = /^Bearer\s+(.+)$/i.exec(raw.trim())
  if (match === null) return undefined
  const token = match[1]?.trim() ?? ""
  return token === "" ? undefined : token
}

function constantTimeEquals(left: string, right: string): boolean {
  const a = Buffer.from(left, "utf8")
  const b = Buffer.from(right, "utf8")
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

/** Persistent virtual key service. */
export class KeyStore {
  private readonly path: string

  /** @param path - `gateway-keys.json` path. */
  constructor(path: string) {
    this.path = path
  }

  private read(): GatewayKeyStore {
    const raw = readJsonIfExists(this.path)
    if (raw === undefined) return { version: 1, keys: [] }
    if (raw === null || typeof raw !== "object" || !Array.isArray((raw as { keys?: unknown }).keys)) {
      return { version: 1, keys: [] }
    }
    const keys = ((raw as { keys: unknown[] }).keys).filter((item): item is VirtualKeyRecord => (
      item !== null && typeof item === "object"
      && typeof Reflect.get(item, "id") === "string"
      && typeof Reflect.get(item, "key") === "string"
    )).map((item) => {
      const rawAllow: unknown = (item as { readonly allow?: unknown }).allow
      return {
        ...item,
        allow: Array.isArray(rawAllow) ? rawAllow.filter((entry): entry is string => typeof entry === "string") : [],
      }
    })
    return { version: 1, keys }
  }

  private write(store: GatewayKeyStore): void {
    writeJsonAtomic(this.path, store)
  }

  /** Full records including secrets; never expose through HTTP. */
  records(): readonly VirtualKeyRecord[] {
    return this.read().keys
  }

  /** Issue a key; the plaintext appears only in the returned record. */
  issue(input: { readonly agent?: string; readonly label?: string; readonly allow: unknown }, now: () => Date = () => new Date()): VirtualKeyRecord {
    const allow = validateAllow(input.allow)
    const agent = typeof input.agent === "string" && input.agent.trim() !== "" ? input.agent.trim() : "unnamed"
    const label = typeof input.label === "string" ? input.label.trim() : ""
    const store = this.read()
    const record: VirtualKeyRecord = {
      id: `GK-${Date.now().toString(36)}-${randomBytes(2).toString("hex")}`,
      key: `vk-${randomBytes(16).toString("hex")}`,
      agent,
      label,
      createdAt: now().toISOString(),
      allow,
    }
    this.write({ version: 1, keys: [...store.keys, record] })
    return record
  }

  /** Revoke by id or secret value; soft delete keeps the audit record. */
  revoke(idOrKey: string, now: () => Date = () => new Date()): boolean {
    const store = this.read()
    let changed = false
    const keys = store.keys.map((record) => {
      if (changed || (record.id !== idOrKey && record.key !== idOrKey) || record.revokedAt !== undefined) return record
      changed = true
      return { ...record, revokedAt: now().toISOString() }
    })
    if (!changed) return false
    this.write({ version: 1, keys })
    return true
  }

  /** Redacted key list; never includes the plaintext. */
  list(): readonly PublicKeyRecord[] {
    return this.read().keys.map(({ key, ...rest }) => ({
      ...rest,
      keyHint: `${key.slice(0, 8)}…`,
    }))
  }

  /** Verify request headers. Authentication is always enforced. */
  verify(headers: Readonly<Record<string, string | string[] | undefined>>): KeyVerification {
    const token = bearerOf(headers)
    if (token === undefined) return { ok: false, status: 401, code: "missing_key", enforced: true }
    const store = this.read()
    let matched: VirtualKeyRecord | undefined
    for (const record of store.keys) {
      if (record.revokedAt === undefined && constantTimeEquals(record.key, token)) matched = record
    }
    if (matched === undefined) return { ok: false, status: 401, code: "invalid_key", enforced: true }
    return { ok: true, record: matched, enforced: true }
  }

  /** Number of live and revoked records. */
  counts(): { readonly total: number; readonly active: number; readonly revoked: number } {
    const keys = this.read().keys
    const active = keys.filter((record) => record.revokedAt === undefined).length
    return { total: keys.length, active, revoked: keys.length - active }
  }
}
