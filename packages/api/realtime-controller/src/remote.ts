/**
 * Remote surface for the realtime event stream.
 *
 * `follow` is a Typert stream method (`mode: "stream"`): the client opens the
 * stream once and receives frames as they are written. The caller's role is read
 * on every poll, not once at connect time, so a role change or removal takes
 * effect on the next event instead of on the next reconnect.
 *
 * @module @matter/realtime-controller/remote
 */

import type { Context } from "@deepseek-ai/cordis"
import { Remote, RemoteError, TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol"
import { MatterRemoteError } from "@matter/matter-http-client"
import { decideRequest } from "@matter/authorize"
import type { MatterEvent } from "@matter/events"
import { identityOf, type CallerIdentity } from "./caller.ts"
import type { EventFrameDto, FollowRequest } from "./dto.ts"
import type { RealtimeBackend } from "./service.ts"

/** Resolves who is calling, per invocation. */
export type RealtimeCallerResolver = (invocation: Context["invocation"]) => CallerIdentity

/**
 * Extra row-level visibility check applied after the role gate. Local hosts pass
 * team visibility and private-document grants; the remote backend delegates
 * filtering to the standalone service's SSE stream.
 */
export type RealtimeEventFilter = (caller: CallerIdentity, event: MatterEvent) => boolean

/** Remote namespace for the event stream. */
export class RealtimeRemoteService extends TypertRemoteService {
  /**
   * @param ctx - owning context.
   * @param service - stream orchestration.
   * @param resolveCaller - principal resolver supplied by the host.
   */
  constructor(
    ctx: Context,
    private readonly service: RealtimeBackend,
    private readonly resolveCaller: RealtimeCallerResolver,
    private readonly filter?: RealtimeEventFilter,
  ) {
    super(ctx, "matterEvents")
  }

  /**
   * Follow the event stream from a cursor.
   *
   * A caller whose role cannot view resources receives no frames at all: the
   * filter is re-evaluated on every poll from the invocation's current principal.
   * @param request - starting cursor.
   * @param signal - subscription cancellation.
   * @returns frames in sequence order.
   */
  @Remote({ mode: "stream" })
  follow(request: FollowRequest, signal: AbortSignal): AsyncIterable<EventFrameDto> {
    const since = Number.isFinite(request.since) ? request.since : 0
    const resolve = (): CallerIdentity | undefined => {
      try {
        return this.resolveCaller(this.ctx.invocation)
      } catch {
        return undefined
      }
    }
    const canSeeChannelEvent = this.service.canSeeChannelEvent?.bind(this.service)
    const visible = (event: MatterEvent): boolean => {
      // Read the principal on every event so a removal or a role change lands
      // without waiting for the client to reconnect.
      const caller = resolve()
      if (caller === undefined) return false
      if (!decideRequest({
        role: caller.role,
        action: "resource.view",
        ...(caller.scopes === undefined ? {} : { scopes: caller.scopes }),
      }).allowed) return false
      if (isChannelFrame({ type: event.type, entityKind: event.entity.kind, entityId: event.entity.id })) {
        if (canSeeChannelEvent === undefined || !isChannelEntityKind(event.entity.kind)) return false
        if (!canSeeChannelEvent(event, caller.actor.actorId)) return false
      }
      return this.filter === undefined ? true : this.filter(caller, event)
    }
    // The output is the authority: a backend may drop `visible` (the remote SSE
    // adapter does), so every frame is checked again here. A backend without
    // caller-scoped channel visibility fails closed for private channel shapes.
    const frameVisible = (frame: EventFrameDto): boolean => {
      const caller = resolve()
      if (caller === undefined) return false
      if (!decideRequest({
        role: caller.role,
        action: "resource.view",
        ...(caller.scopes === undefined ? {} : { scopes: caller.scopes }),
      }).allowed) return false
      const event: MatterEvent = {
        seq: frame.seq,
        type: frame.type,
        entity: { kind: frame.entityKind, id: frame.entityId },
        rev: frame.rev,
        actorId: frame.actorId,
        at: frame.at,
        patch: undefined,
      }
      if (isChannelFrame(frame)) {
        if (canSeeChannelEvent === undefined || !isChannelEntityKind(frame.entityKind)) return false
        try {
          if (!canSeeChannelEvent(event, caller.actor.actorId)) return false
        } catch {
          return false
        }
      }
      if (this.filter !== undefined) {
        try {
          if (!this.filter(caller, event)) return false
        } catch {
          return false
        }
      }
      return true
    }
    return wrapStream(this.service.follow({ since, signal, visible }), frameVisible)
  }
}

/**
 * Whether a frame carries an Agent Channel or Handoff event. The check uses
 * both the type prefix and the entity family so an adapter cannot launder a
 * channel frame under an unrelated event type.
 * @param frame - wire frame fields.
 * @returns true for channel/handoff-scoped frames.
 */
function isChannelFrame(frame: Pick<EventFrameDto, "type" | "entityKind" | "entityId">): boolean {
  return frame.type.startsWith("channel/")
    || frame.type.startsWith("handoff/")
    || isChannelEntityKind(frame.entityKind)
}

/**
 * Entity families whose membership the local visibility check understands.
 * @param kind - event entity kind.
 * @returns true when channel participation can decide visibility.
 */
function isChannelEntityKind(kind: string): boolean {
  return kind === "channel" || kind === "handoff" || kind === "message"
}

/** Re-throw a transport failure with its stable Remote code. */
async function *wrapStream(source: AsyncIterable<EventFrameDto>, visible: (frame: EventFrameDto) => boolean): AsyncIterable<EventFrameDto> {
  try {
    for await (const frame of source) {
      if (visible(frame)) yield frame
    }
  } catch (error) {
    if (error instanceof MatterRemoteError) {
      throw new RemoteError(error.code as never, error.message, (error.details ?? {}) as never)
    }
    throw error
  }
}
