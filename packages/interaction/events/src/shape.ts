/**
 * The wire shape of one Matter event, and the rules a payload must pass.
 *
 * ## Why the shape is validated here
 *
 * `outbox` is written by domain code, so the cheapest mistake is stuffing a whole
 * record or a transcript into `payload` "because it was already in hand". By the
 * time that reaches a subscriber it is a bandwidth bill and a leak. The check runs
 * where rows become events, which is the only place every event passes through.
 *
 * ## Why unknown types are not an error
 *
 * A new event type ships server-first; old clients must ignore it rather than
 * white-screen. {@link eventOf} therefore rejects a *malformed* event but leaves
 * the type as a string for the caller to match against.
 *
 * @module @matter/events/shape
 */

import type { OutboxRow } from "@matter/storage"

/** Every failure the event layer can report. */
export type EventErrorCode =
  /** `payload` carries a field that must never leave the server. */
  | "event/payload-forbidden-key"
  /** `payload` is larger than one event may be. */
  | "event/payload-too-large"
  /** `patch` used a key outside the three the protocol defines. */
  | "event/patch-unknown-key"

/** Event-layer failure carrying a stable code. */
export class EventError extends Error {
  /** Stable machine-routable failure code; route on this, never parse the message. */
  readonly code: EventErrorCode

  /**
   * @param code - stable failure code.
   * @param message - human-readable detail; never parsed.
   * @param options - standard error options.
   */
  constructor(code: EventErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.code = code
    this.name = new.target.name
  }
}

/** One event as a subscriber receives it. */
export interface MatterEvent {
  /** Monotonic sequence the subscriber advances over. */
  readonly seq: number
  /** Event type; unknown values are the client's cue to ignore. */
  readonly type: string
  /** Primary entity the event is about. */
  readonly entity: { readonly kind: string; readonly id: string }
  /** Revision the event describes, when the entity has one. */
  readonly rev: number | undefined
  /** Actor that caused it. */
  readonly actorId: string | undefined
  /** When it happened. */
  readonly at: number
  /** What changed, in the three-key form below. */
  readonly patch: EventPatch | undefined
}

/** The only three keys a patch may carry. */
export interface EventPatch {
  /** Field-level changes; `from`/`to` let a client tell "added" from "removed". */
  readonly fields?: Readonly<Record<string, { readonly from: unknown; readonly to: unknown }>>
  /** Entities changed in the same transaction. */
  readonly ids?: readonly string[]
  /** Cache keys that only need invalidation. */
  readonly invalidate?: readonly string[]
}

/**
 * Payload keys that must never appear: a full record, a body, or a transcript.
 *
 * Matched case-insensitively at any depth, because the failure is almost always a
 * spread (`payload: { ...issue }`) rather than a deliberate choice.
 */
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  "md",
  "blocks",
  "blocksjson",
  "transcript",
  "toolinput",
  "toolargs",
  "messages",
  "passwordhash",
  "tokenhash",
])

/** One event may carry at most this many bytes of detail. */
export const MAX_PAYLOAD_BYTES = 16 * 1024

/** Patch keys the protocol defines. */
const PATCH_KEYS: ReadonlySet<string> = new Set(["fields", "ids", "invalidate"])

/**
 * Reject a payload that carries something it may not.
 *
 * Exported so every write path that stores a summary payload (event outbox or
 * activity timeline row) enforces the same forbidden-key and size rules.
 * @param payload - candidate detail.
 * @param path - dotted path used in messages.
 * @throws EventError `event/payload-forbidden-key` or `event/payload-too-large`.
 */
export function assertEventPayload(payload: unknown, path = "payload"): void {
  const bytes = Buffer.byteLength(JSON.stringify(payload) ?? "", "utf8")
  if (bytes > MAX_PAYLOAD_BYTES) {
    throw new EventError(
      "event/payload-too-large",
      `${path} is ${String(bytes)} bytes; limit is ${String(MAX_PAYLOAD_BYTES)}`,
    )
  }
  assertPayload(payload, path)
}

/**
 * Reject a payload that carries something it may not.
 * @param payload - candidate detail.
 * @param path - dotted path used in messages.
 */
function assertPayload(payload: unknown, path: string): void {
  if (payload === null || typeof payload !== "object") return
  if (Array.isArray(payload)) {
    payload.forEach((item, index) => { assertPayload(item, `${path}[${String(index)}]`) })
    return
  }
  for (const [key, value] of Object.entries(payload as Record<string, unknown>)) {
    if (FORBIDDEN_KEYS.has(key.toLowerCase())) {
      throw new EventError(
        "event/payload-forbidden-key",
        `${path}.${key} may not leave the server; events carry a summary, not the record`,
      )
    }
    assertPayload(value, `${path}.${key}`)
  }
}

/**
 * Normalize a stored payload into the three-key patch form.
 *
 * A payload that already uses those keys is passed through; anything else is
 * wrapped in `fields` so a handler's `{ status: "done" }` still reaches the
 * client instead of being dropped.
 * @param payload - stored detail.
 * @returns the patch, or `undefined`.
 */
function patchOf(payload: unknown): EventPatch | undefined {
  if (payload === undefined || payload === null) return undefined
  const record = payload as Record<string, unknown>
  const keys = Object.keys(record)
  const isPatch = keys.length > 0 && keys.every((key) => PATCH_KEYS.has(key))
  if (isPatch) return record as EventPatch
  const fields: Record<string, { from: unknown; to: unknown }> = {}
  for (const [key, value] of Object.entries(record)) {
    fields[key] = { from: undefined, to: value }
  }
  return { fields }
}

/**
 * Turn one outbox row into an event, rejecting payloads that break the contract.
 * @param row - stored outbox row.
 * @returns the event.
 * @throws EventError `event/payload-forbidden-key` or `event/payload-too-large`.
 */
export function eventOf(row: OutboxRow): MatterEvent {
  if (row.payload !== undefined) assertEventPayload(row.payload)
  const patch = patchOf(row.payload)
  return {
    seq: row.seq,
    type: row.type,
    entity: { kind: row.entityKind, id: row.entityId },
    rev: row.rev,
    actorId: row.actorId,
    at: row.at,
    patch: row.ids === undefined || row.ids.length === 0
      ? patch
      : { ...(patch ?? {}), ids: row.ids },
  }
}
