/**
 * Wire shapes for the realtime Remote surface.
 *
 * `fields` is carried as JSON text rather than an object: Typert descriptors
 * reject `unknown`, and a field change's `from` / `to` values are arbitrary JSON
 * by design. The client parses it once.
 *
 * @module @matter/realtime-controller/dto
 */

/** Request to follow the event stream from a cursor. */
export interface FollowRequest {
  /** Last sequence the client consumed; `0` starts at the earliest retained event. */
  readonly since: number
}

/** One frame on the event stream. */
export interface EventFrameDto {
  /** Monotonic sequence; `0` on a reset frame. */
  readonly seq: number
  /** Event type, or `reset` when the cursor fell below retention. */
  readonly type: string
  /** Entity family the event is about; empty on a reset frame. */
  readonly entityKind: string
  /** Entity id inside that family; empty on a reset frame. */
  readonly entityId: string
  /** Entity revision, when the event describes one. */
  readonly rev?: number
  /** Actor that caused it. */
  readonly actorId?: string
  /** When it happened. */
  readonly at: number
  /** `{ field: { from, to } }` serialized as JSON, when the event carries field changes. */
  readonly fieldsJson?: string
  /** Entities changed in the same transaction, when the event is a batch. */
  readonly ids?: readonly string[]
  /** Cache keys that only need invalidation. */
  readonly invalidate?: readonly string[]
  /** True when the client must reload from scratch instead of applying deltas. */
  readonly reset?: boolean
}
