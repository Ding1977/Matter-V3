/**
 * Subscriber cursor over the outbox.
 *
 * The stream owns no state of its own: a subscriber's position is the `since`
 * number it passes in, which is what lets a reconnect resume from the last frame
 * it saw instead of replaying the workspace.
 *
 * ## Reset instead of silence
 *
 * Retention deletes old rows. A cursor that now sits below the retained floor has
 * missed events, and returning an empty batch would look like "nothing happened".
 * {@link EventStream.poll} reports `reset: true` in that case, which is the client's
 * cue to reload from scratch.
 *
 * @module @matter/events/cursor
 */

import type { MatterDb } from "@matter/storage"
import { eventOf, type MatterEvent } from "./shape.ts"

/** One poll result. */
export interface EventBatch {
  /** Events after `since`, ascending. */
  readonly events: readonly MatterEvent[]
  /** Cursor to pass to the next poll; unchanged when the batch is empty. */
  readonly next: number
  /** True when `since` fell below retention: the client must reload everything. */
  readonly reset: boolean
}

/** Read side of the stream. */
export interface EventStream {
  /** Highest written sequence. */
  head(): number
  /**
   * Read events after a cursor.
   * @param input.since - last consumed sequence; `0` starts at the retained floor.
   * @param input.limit - maximum events; defaults to 100.
   * @returns the batch.
   */
  poll(input: { readonly since: number; readonly limit?: number }): EventBatch
}

/** Default page size. */
const DEFAULT_LIMIT = 100

/**
 * Bind a stream to one database.
 * @param db - open Matter database.
 * @returns the stream.
 */
export function createEventStream(db: MatterDb): EventStream {
  return {
    head: () => db.read((tx) => tx.outbox.head()),
    poll: ({ since, limit = DEFAULT_LIMIT }) => db.read((tx) => {
      const floor = tx.outbox.minSeq()
      // A cursor below the retained floor has lost rows. `since === floor - 1` is
      // still contiguous, so the comparison is strict.
      if (since > 0 && since < floor - 1) {
        return { events: [], next: since, reset: true }
      }
      const rows = tx.outbox.since(since, limit)
      if (rows.length === 0) return { events: [], next: since, reset: false }
      const events = rows.map((row) => eventOf(row))
      const last = events.at(-1)
      return { events, next: last === undefined ? since : last.seq, reset: false }
    }),
  }
}
