/**
 * Cordis host entry for the comment Remote surface.
 *
 * Local mode (default) injects `matterDb` and applies the same private-document
 * visibility predicate as the document controller. Remote mode
 * (`remote: { url, tokenEnv? }`) opens no database and forwards to the
 * standalone service, which applies visibility from the token's role.
 *
 * @module @matter/comment-controller/host
 */

import type { Context } from "@deepseek-ai/cordis"
import { decide } from "@matter/authorize"
import { actorOfInvocation, hasResourceGrant } from "@matter/identity"
import { createMatterHttpClient } from "@matter/matter-http-client"
import { teamScopeVisible } from "@matter/team"
import type { ActorContext, DocumentRecord, MatterDb } from "@matter/storage"
import type { MemberRole } from "@matter/vocab"
import { commentCallerOf, roleOfActor } from "./caller.ts"
import { CommentRemoteService } from "./remote.ts"
import { CommentRemoteBackend } from "./remote-backend.ts"
import { CommentControllerService, type CommentBackend } from "./service.ts"

/** Loader label. */
export const name = "matter-comment-controller"

/** Services required before this plugin may mount; local `matterDb` is resolved lazily. */
export const inject = [] as const

/** Remote backend selection. */
export interface RemoteBackendConfig {
  readonly url: string
  readonly tokenEnv?: string
}

/** Deployment choices for the controller. */
export interface Config {
  readonly workspaceId?: string
  readonly remote?: RemoteBackendConfig
  readonly now?: () => number
}

/**
 * Publish the comment Remote service.
 * @param ctx - owning context.
 * @param config - workspace, remote backend or both.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const workspaceId = config.workspaceId ?? "default"
  const owner: ActorContext = { kind: "owner", actorId: "owner", workspaceId }
  const mount = (backend: CommentBackend): void => {
    void new CommentRemoteService(ctx, backend, (invocation) => commentCallerOf(invocation, owner))
  }
  if (config.remote !== undefined) {
    const tokenEnv = config.remote.tokenEnv ?? "MATTER_TOKEN"
    const client = createMatterHttpClient({ baseUrl: config.remote.url, token: () => process.env[tokenEnv] })
    mount(new CommentRemoteBackend(client))
    return
  }
  const mountLocal = (db: MatterDb): void => {
    const visibility = (actor: ActorContext, document: DocumentRecord): boolean => {
      if (actor.kind === "owner") return true
      const role: MemberRole = roleOfActor(actor)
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
    mount(new CommentControllerService(db, config.now, visibility))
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
