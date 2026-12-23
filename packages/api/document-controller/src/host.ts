/**
 * Cordis host entry for the document Remote surface.
 *
 * Local mode (default) injects `matterDb` and applies the local role visibility
 * predicate. Remote mode (`remote: { url, tokenEnv? }`) opens no database; the
 * standalone service applies visibility from the configured token's role.
 *
 * @module @matter/document-controller/host
 */

import type { Context } from "@deepseek-ai/cordis"
import { decide } from "@matter/authorize"
import { actorOfInvocation, hasResourceGrant } from "@matter/identity"
import { createMatterHttpClient } from "@matter/matter-http-client"
import { teamScopeVisible } from "@matter/team"
import type { ActorContext, DocumentRecord, MatterDb } from "@matter/storage"
import type { MemberRole } from "@matter/vocab"
import { DocumentRemoteService } from "./remote.ts"
import { DocumentRemoteBackend } from "./remote-backend.ts"
import { DocumentService, type DocumentBackend } from "./service.ts"

/**
 * Read the workspace role a non-owner local actor carries.
 * @param actor - acting principal.
 * @returns the role, or `undefined` for an actor that is not a member.
 */
function roleOf(actor: ActorContext): MemberRole | undefined {
  if (actor.kind === "member") return "member"
  if (actor.kind === "service") return "admin"
  return undefined
}

/** Loader label. */
export const name = "matter-document-controller"

/** Services required before this plugin may mount; local `matterDb` is resolved lazily. */
export const inject = [] as const

/** Remote backend selection. */
export interface RemoteBackendConfig {
  /** Base URL of the standalone Matter data service, for example `http://192.168.3.153:3211`. */
  readonly url: string
  /** Environment variable holding the personal token; defaults to `MATTER_TOKEN`. */
  readonly tokenEnv?: string
}

/** Deployment choices for the controller. */
export interface Config {
  /** Workspace every local call acts in; defaults to `default`. */
  readonly workspaceId?: string
  /** When set, forward to the standalone service instead of opening a local database. */
  readonly remote?: RemoteBackendConfig
}

/**
 * Publish the document Remote service.
 * @param ctx - owning context.
 * @param config - workspace, remote backend or both.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const workspaceId = config.workspaceId ?? "default"
  const owner: ActorContext = { kind: "owner", actorId: "owner", workspaceId }
  const mount = (backend: DocumentBackend): void => {
    void new DocumentRemoteService(ctx, backend, (invocation) => actorOfInvocation(invocation, owner))
  }
  if (config.remote !== undefined) {
    const tokenEnv = config.remote.tokenEnv ?? "MATTER_TOKEN"
    const client = createMatterHttpClient({ baseUrl: config.remote.url, token: () => process.env[tokenEnv] })
    mount(new DocumentRemoteBackend(client))
    return
  }
  const mountLocal = (db: MatterDb): void => {
    const visibility = (actor: ActorContext, document: DocumentRecord): boolean => {
      if (actor.kind === "owner") return true
      const role = roleOf(actor)
      if (role === undefined) return false
      const action = document.visibility === "private" ? "document.viewPrivate" : "resource.view"
      const granted = document.visibility === "private" && actor.kind === "member"
        && hasResourceGrant(db, {
          workspaceId: document.workspaceId,
          resourceKind: "document",
          resourceId: document.id,
          memberId: actor.actorId,
          action: "document.viewPrivate",
        })
      return decide({ role, action, ...(granted ? { granted: true } : {}) }).allowed
        && teamScopeVisible(db, { workspaceId: actor.workspaceId, userId: actor.actorId, role }, document.teamId)
    }
    mount(new DocumentService(db, undefined, visibility))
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
