/**
 * `@matter/agent-channel-controller` — Agent Channels over DSH's Typert Remote gateway.
 *
 * Namespace `matterChannels` projects channel read models, messaging, handoff
 * control, runtime approvals, policy and webhook governance through one
 * generated, policy-mapped contract. Worker-only lease settlement stays on the
 * restricted `channel.work` HTTP RPC.
 *
 * @module @matter/agent-channel-controller
 */

export type * from "./dto.ts"
export { AgentChannelRemoteService, type AgentChannelCallerResolver } from "./remote.ts"
export { AgentChannelRemoteBackend } from "./remote-backend.ts"
export { apply, type Config, type RemoteBackendConfig } from "./host.ts"
export {
  AgentChannelControllerService,
  type ChannelBackend,
  type ChannelControllerCaller,
  type ChannelControllerOptions,
} from "./service.ts"
