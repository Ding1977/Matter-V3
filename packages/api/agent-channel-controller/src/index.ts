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
export { apply, type Config } from "./host.ts"
export { AgentChannelControllerService, type ChannelControllerCaller, type ChannelControllerOptions } from "./service.ts"
