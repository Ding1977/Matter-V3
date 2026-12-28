/**
 * `@matter/events` — the event stream's read side.
 *
 * Three pieces: the wire shape and its payload rules ({@link eventOf}), a
 * subscriber cursor over the outbox ({@link createEventStream}), and the activity
 * timeline projection ({@link rebuildTimeline}).
 *
 * Nothing here decides *who may see* an event; that filter needs a principal and
 * lands with the gateway. This package answers "what happened after seq N" and
 * "what does this record's history look like".
 *
 * @module @matter/events
 */

export {
  EventError,
  MAX_PAYLOAD_BYTES,
  assertEventPayload,
  eventOf,
  type EventErrorCode,
  type EventPatch,
  type MatterEvent,
} from "./shape.ts"

export {
  createEventStream,
  type EventBatch,
  type EventStream,
} from "./cursor.ts"

export {
  listTimeline,
  rebuildTimeline,
  type TimelineRebuildResult,
} from "./timeline.ts"
