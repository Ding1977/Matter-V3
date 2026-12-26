/**
 * Command Code Provider API session header resolution.
 *
 * Command Code requires `CommandCode-Session-Id` on chat-completions,
 * responses, and messages upstream calls: one stable value per conversation.
 * The gateway resolves it from operator-configured headers, then client
 * session headers or body hints, and always emits a valid printable ASCII
 * value of 1-256 characters.
 *
 * @module @matter/llm-gateway/commandcode-session
 */

import { createHash, randomUUID } from "node:crypto"

/** Session header name emitted on Command Code upstream requests. */
export const COMMANDCODE_SESSION_HEADER = "CommandCode-Session-Id"

/**
 * Client header names read as session-id sources, in priority order.
 * Node lowercases incoming header names, so all names are lowercase.
 */
export const COMMANDCODE_SESSION_SOURCE_HEADERS = [
  "commandcode-session-id",
  "x-claude-code-session-id",
  "session-id",
  "session_id",
  "x-session-affinity",
  "x-deepseek-harness-session-id",
  "agent-session-id",
  "x-session-id",
  "x-opencode-session",
] as const

/** Incoming request headers shape (Node lowercases names). */
export type HeaderValues = Readonly<Record<string, string | string[] | undefined>>

/** Chat request subset used for the body session-id fallback. */
export type SessionBodyHint = Readonly<Record<string, unknown>>

const MAX_SESSION_ID_LENGTH = 256
const PRINTABLE_ASCII = /^[\x20-\x7E]+$/
const RESERVED_SESSION_IDS = new Set(["null", "undefined"])
const CONFIGURED_SESSION_HEADER = COMMANDCODE_SESSION_HEADER.toLowerCase()

function headerValue(headers: HeaderValues, name: string): string | undefined {
  const direct = headers[name]
  if (direct !== undefined) return Array.isArray(direct) ? direct[0] : direct
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== name) continue
    const raw = Array.isArray(value) ? value[0] : value
    if (raw !== undefined) return raw
  }
  return undefined
}

function isReserved(value: string): boolean {
  return RESERVED_SESSION_IDS.has(value.toLowerCase())
}

function normalizedSessionId(trimmed: string): string | undefined {
  if (trimmed === "" || isReserved(trimmed)) return undefined
  if (trimmed.length > MAX_SESSION_ID_LENGTH || !PRINTABLE_ASCII.test(trimmed)) return undefined
  return trimmed
}

function hashedSessionId(value: string): string {
  return `cc-${createHash("sha256").update(value).digest("hex")}`
}

/**
 * Resolve the Command Code session id for one upstream request.
 *
 * Priority: first valid client header in {@link COMMANDCODE_SESSION_SOURCE_HEADERS},
 * then a valid `user` body hint, then a deterministic hash of the first
 * non-empty invalid candidate, else a fresh random UUID. Values containing
 * only whitespace or literal `null`/`undefined` are absent candidates.
 */
export function resolveCommandCodeSessionId(headers: HeaderValues, input?: SessionBodyHint): string {
  let invalid: string | undefined
  const consider = (raw: string | undefined): string | undefined => {
    if (raw === undefined) return undefined
    const trimmed = raw.trim()
    if (trimmed === "" || isReserved(trimmed)) return undefined
    const valid = normalizedSessionId(trimmed)
    if (valid !== undefined) return valid
    invalid ??= trimmed
    return undefined
  }
  for (const name of COMMANDCODE_SESSION_SOURCE_HEADERS) {
    const found = consider(headerValue(headers, name))
    if (found !== undefined) return found
  }
  if (typeof input?.user === "string") {
    const found = consider(input.user)
    if (found !== undefined) return found
  }
  return invalid === undefined ? randomUUID() : hashedSessionId(invalid)
}

/**
 * Set `CommandCode-Session-Id` on an upstream header map for commandcode only.
 * An operator-configured header with the same case-insensitive name is kept
 * unchanged; other providers are untouched.
 */
export function applyCommandCodeSessionHeader(
  provider: string,
  headers: Record<string, string>,
  requestHeaders: HeaderValues,
  input?: SessionBodyHint,
): void {
  if (provider !== "commandcode") return
  if (Object.keys(headers).some((name) => name.toLowerCase() === CONFIGURED_SESSION_HEADER)) return
  headers[COMMANDCODE_SESSION_HEADER] = resolveCommandCodeSessionId(requestHeaders, input)
}

/**
 * Copy client session headers onto the Responses entry's loopback chat request.
 * Values that cannot be sent safely are dropped; the downstream chat handler
 * resolves the final session id and emits a legal value either way.
 */
export function forwardCommandCodeSessionHeaders(
  source: HeaderValues,
  target: Record<string, string>,
): void {
  for (const name of COMMANDCODE_SESSION_SOURCE_HEADERS) {
    const raw = headerValue(source, name)
    if (raw === undefined || raw === "") continue
    if (name === "x-opencode-session") {
      target[name] = raw
      continue
    }
    const trimmed = raw.trim()
    if (trimmed === "" || !PRINTABLE_ASCII.test(trimmed)) continue
    target[name] = trimmed
  }
}
