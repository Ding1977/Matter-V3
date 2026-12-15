/**
 * `@matter/realtime-controller` — the event stream's Remote surface.
 *
 * One stream method, `matterEvents/follow`, over `@matter/events`' cursor, plus
 * the SSE transport (`/api/v1/events`) over the same cursor for external HTTP
 * clients. The MCP transport lives in `@matter/mcp` (`matter_watch`).
 *
 * @module @matter/realtime-controller
 */

export { identityOf, type CallerIdentity } from "./caller.ts"
export type { EventFrameDto, FollowRequest } from "./dto.ts"
export { RealtimeRemoteService, type RealtimeCallerResolver } from "./remote.ts"
export { RealtimeService, frameOf, type FollowOptions } from "./service.ts"
export {
  MATTER_SESSION_COOKIE,
  SSE_PATH,
  createSseHandler,
  registerSseRoute,
  sseFrame,
  type SseHandler,
  type SseHandlerDeps,
  type SseWebServer,
} from "./sse.ts"
