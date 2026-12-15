/**
 * `@matter/realtime-controller` — the event stream's Remote surface.
 *
 * One stream method, `matterEvents/follow`, over `@matter/events`' cursor. The
 * HTTP / SSE and MCP transports of the same stream are later slices; this one is
 * what a Cordis client subscribes through.
 *
 * @module @matter/realtime-controller
 */

export { identityOf, type CallerIdentity } from "./caller.ts"
export type { EventFrameDto, FollowRequest } from "./dto.ts"
export { RealtimeRemoteService, type RealtimeCallerResolver } from "./remote.ts"
export { RealtimeService, type FollowOptions } from "./service.ts"
