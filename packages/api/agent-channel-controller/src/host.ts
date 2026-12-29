/**
 * Cordis host entry for the Agent Channels Remote gateway.
 *
 * Local mode (default) resolves `matterDb` and mounts the in-process
 * controller service. Remote mode (`remote: { url, tokenEnv? }`) opens no
 * database and forwards the same Remote methods to the standalone Matter data
 * service over HTTP.
 *
 * @module @matter/agent-channel-controller/host
 */

import type { Context } from "@deepseek-ai/cordis"
import type { MatterMemberPrincipal } from "@matter/identity"
import { createMatterHttpClient } from "@matter/matter-http-client"
import type { MatterDb } from "@matter/storage"
import { AgentChannelRemoteService } from "./remote.ts"
import { AgentChannelRemoteBackend } from "./remote-backend.ts"
import { AgentChannelControllerService, type ChannelBackend, type ChannelControllerCaller } from "./service.ts"

/** Loader label. */
export const name = "matter-agent-channel-controller"

/** Services required before this plugin may mount; local `matterDb` is resolved lazily. */
export const inject = [] as const

/** Remote backend selection. */
export interface RemoteBackendConfig {
  /** Base URL of the standalone Matter data service, for example `http://192.168.3.153:3211`. */
  readonly url: string
  /** Environment variable holding the personal token; defaults to `MATTER_TOKEN`. */
  readonly tokenEnv?: string
}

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
  /** When set, forward to the standalone service instead of opening a local database. */
  readonly remote?: RemoteBackendConfig
}

/**
 * Publish `matterChannels` over Typert's Remote gateway.
 * @param ctx - owning Cordis context; local mode needs `matterDb`.
 * @param config - workspace/clock/fallback overrides and the optional remote backend.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const workspaceId = config.workspaceId ?? "default"
  const resolveCaller = (invocation: Context["invocation"]): ChannelControllerCaller | undefined => {
    const principal = invocation?.peer.principal
    if (principal === undefined || principal.kind === "owner") return { memberId: config.ownerMemberId ?? "owner", role: "owner" }
    if (principal.kind !== "matter-member") return undefined
    const member = principal as MatterMemberPrincipal
    if (member.workspaceId !== workspaceId) return undefined
    const scopes = member.scopes
    return {
      memberId: member.memberId,
      role: member.role,
      ...(scopes === undefined || scopes.length === 0 ? {} : { scopes }),
    }
  }
  const mount = (backend: ChannelBackend): void => {
    void new AgentChannelRemoteService(ctx, backend, resolveCaller)
  }
  if (config.remote !== undefined) {
    const tokenEnv = config.remote.tokenEnv ?? "MATTER_TOKEN"
    const client = createMatterHttpClient({ baseUrl: config.remote.url, token: () => process.env[tokenEnv] })
    mount(new AgentChannelRemoteBackend(client))
    return
  }
  const mountLocal = (db: MatterDb): void => {
    mount(new AgentChannelControllerService(db, {
      workspaceId,
      ...(config.now === undefined ? {} : { now: config.now }),
      ...(config.webhookAllowedHosts === undefined ? {} : { webhookAllowedHosts: config.webhookAllowedHosts }),
    }))
  }
  const db = ctx.get("matterDb") as MatterDb | undefined
  if (db !== undefined) {
    mountLocal(db)
    return
  }
  ctx.inject(["matterDb"], (dbCtx) => {
    mountLocal(dbCtx.get("matterDb") as MatterDb)
  })
}
