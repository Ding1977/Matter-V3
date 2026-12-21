/**
 * Realtime service: an async stream over the outbox cursor.
 *
 * `follow` is a loop, not a subscription with a registry: each iteration polls the
 * outbox from the client's own cursor, yields whatever arrived, and sleeps until
 * the next poll. Nothing is held between connections except the database itself,
 * so a dropped client simply stops polling — there is no leak to clean up and no
 * fan-out table to keep in sync.
 *
 * The cursor advances over hidden events exactly as it does in `@matter/events`:
 * a filtered-out event is consumed, not re-read.
 *
 * @module @matter/realtime-controller/service
 */

import { createEventStream, type MatterEvent } from "@matter/events"
import type { MatterDb } from "@matter/storage"
import type { EventFrameDto } from "./dto.ts"

/** Options for one follow stream. */
export interface FollowOptions {
  /** First cursor to read from. */
  readonly since: number
  /** Cancellation; ends the iteration. */
  readonly signal: AbortSignal
  /** Keep one event; omit to deliver everything. */
  readonly visible?: (event: MatterEvent) => boolean
  /** Sleep between empty polls, in milliseconds. */
  readonly pollMs?: number
  /** Maximum events per poll. */
  readonly limit?: number
  /** Clock for reset frames. */
  readonly now?: () => number
}

/** Real-time orchestration over one database handle. */
/** Backend port the Remote surface depends on; implemented by the local service and the HTTP adapter. */
export type RealtimeBackend = Pick<RealtimeService, "follow"> & Partial<Pick<RealtimeService, "canSeeChannelEvent">>

export class RealtimeService {
  /**
   * @param db - database handle.
   */
  constructor(private readonly db: MatterDb) {}

  /**
   * Re-check private Agent Channel event visibility for one member. Non-channel
   * events keep the existing resource.view rule; channel/Handoff events are only
   * visible to current participants (read on every poll, never cached).
   * @param event - candidate event.
   * @param memberId - authenticated member id, or deployment owner fallback.
   * @returns whether the member may receive this event.
   */
  canSeeChannelEvent(event: MatterEvent, memberId: string): boolean {
    if (event.entity.kind === "channel") {
      return this.db.read(tx => tx.channelParticipants.get(event.entity.id, memberId) !== undefined)
    }
    if (event.entity.kind === "message") {
      return this.db.read((tx) => {
        const message = tx.channelMessages.get(event.entity.id)
        return message !== undefined && tx.channelParticipants.get(message.channelId, memberId) !== undefined
      })
    }
    if (event.entity.kind === "handoff") {
      return this.db.read((tx) => {
        const handoff = tx.channelHandoffs.get(event.entity.id)
        return handoff !== undefined && tx.channelParticipants.get(handoff.channelId, memberId) !== undefined
      })
    }
    return true
  }

  /**
   * Follow the event stream from a cursor.
   * @param options - cursor, cancellation, filter and timing.
   * @returns frames in sequence order, beginning with a reset frame when needed.
   */
  async *follow(options: FollowOptions): AsyncIterable<EventFrameDto> {
    const stream = createEventStream(this.db)
    const pollMs = options.pollMs ?? 500
    let since = options.since
    let sentReset = false

    while (!options.signal.aborted) {
      const batch = stream.poll({
        since,
        ...(options.limit === undefined ? {} : { limit: options.limit }),
        ...(options.visible === undefined ? {} : { visible: options.visible }),
      })
      if (batch.reset) {
        if (!sentReset) {
          sentReset = true
          yield resetFrame(since, (options.now ?? Date.now)())
        }
        // A reset tells the client to reload everything; continuing from the
        // current floor resumes the stream without replaying the whole outbox.
        since = 0
        continue
      }
      for (const event of batch.events) yield frameOf(event)
      since = batch.next
      if (batch.events.length === 0) await sleep(pollMs, options.signal)
    }
  }
}

/**
 * Turn one event into a wire frame.
 * @param event - stream event.
 * @returns the frame.
 */
export function frameOf(event: MatterEvent): EventFrameDto {
  const patch = event.patch
  return {
    seq: event.seq,
    type: event.type,
    entityKind: event.entity.kind,
    entityId: event.entity.id,
    ...(event.rev === undefined ? {} : { rev: event.rev }),
    ...(event.actorId === undefined ? {} : { actorId: event.actorId }),
    at: event.at,
    ...(patch?.fields === undefined ? {} : { fieldsJson: JSON.stringify(patch.fields) }),
    ...(patch?.ids === undefined ? {} : { ids: patch.ids }),
    ...(patch?.invalidate === undefined ? {} : { invalidate: patch.invalidate }),
  }
}

/**
 * Build the reset frame that tells a client to reload.
 * @param since - cursor that fell behind retention.
 * @param at - current instant.
 * @returns the frame.
 */
function resetFrame(since: number, at: number): EventFrameDto {
  void since
  return { seq: 0, type: "reset", entityKind: "", entityId: "", at, reset: true }
}

/**
 * Sleep until the next poll or cancellation, whichever comes first.
 * @param ms - delay.
 * @param signal - cancellation.
 */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolveSleep) => {
    const done = (): void => {
      clearTimeout(timer)
      signal.removeEventListener("abort", done)
      resolveSleep()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener("abort", done, { once: true })
  })
}
