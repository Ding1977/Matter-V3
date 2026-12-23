/**
 * Cordis host entry for the Agent Channels Remote gateway.
 *
 * @module @matter/agent-channel-controller/host
 */

import type { Context } from "@deepseek-ai/cordis"
import { createAgentChannelService, type ChannelMember } from "@matter/agent-channel"
import type { MatterMemberPrincipal } from "@matter/identity"
import type { MatterDb } from "@matter/storage"
import { AgentChannelRemoteService } from "./remote.ts"

/** Loader label. */
export const name = "matter-agent-channel-controller"

/** Services required before this plugin may mount. */
export const inject = ["matterDb"] as const

/** Deployment choices for the gateway controller. */
export interface Config {
  /** Workspace whose channels this controller serves; defaults to `default`. */
  readonly workspaceId?: string
  /** In-process fallback actor id when no invocation exists; defaults to `owner`. */
  readonly ownerMemberId?: string
  /** Clock override, mainly for tests. */
  readonly now?: () => number
  /** Explicit deployment allowlist for non-public webhook receiver hostnames; public hosts stay allowed by default. */
  readonly webhookAllowedHosts?: readonly string[]
}

/**
 * Publish `matterChannels` over Typert's Remote gateway.
 * @param ctx - owning Cordis context carrying `matterDb`.
 * @param config - workspace/clock/fallback overrides.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const db = ctx.get("matterDb") as MatterDb
  const workspaceId = config.workspaceId ?? "default"
  const service = createAgentChannelService(db, { workspaceId, validateMembers: true, ...(config.now === undefined ? {} : { now: config.now }), ...(config.webhookAllowedHosts === undefined ? {} : { webhookAllowedHosts: config.webhookAllowedHosts }) })
  const resolveCaller = (invocation: Context["invocation"]): ChannelMember | undefined => {
    const principal = invocation?.peer.principal
    if (principal === undefined || principal.kind === "owner") return { memberId: config.ownerMemberId ?? "owner", role: "owner" }
    if (principal.kind !== "matter-member") return undefined
    const member = principal as MatterMemberPrincipal
    if (member.workspaceId !== workspaceId) return undefined
    return { memberId: member.memberId, role: member.role }
  }
  void new AgentChannelRemoteService(ctx, service, resolveCaller)
}
