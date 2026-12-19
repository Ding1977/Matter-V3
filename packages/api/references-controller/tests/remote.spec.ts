import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Context } from "@deepseek-ai/cordis"
import type { RemoteInvocation } from "@deepseek-ai/dsh-typert-protocol"
import { afterEach, describe, expect, it } from "vitest"
import { createDocument } from "@matter/document"
import { createIssue } from "@matter/issue"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, MatterDb } from "@matter/storage"
import { apply } from "../src/host.ts"
import { identityOf, ReferencesRemoteService, ReferencesService, type ReferencesCallerResolver } from "../src/index.ts"

const dirs: string[] = []
const OWNER: ActorContext = { kind: "owner", actorId: "owner", workspaceId: "WS-1" }

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/**
 * Build a full Remote invocation with the given principal.
 * @param principal - peer principal carried by the invocation.
 * @returns the invocation.
 */
function invocationWith(principal: unknown): RemoteInvocation {
  const controller = new AbortController()
  return {
    request: { namespace: "matterReferences", method: "documentReferences", args: {} },
    service: "matterReferences",
    peer: { id: "peer-1", principal, ctx: undefined as never, signal: controller.signal },
    signal: controller.signal,
  } as unknown as RemoteInvocation
}

let seq = 0
const req = (): string => `req-${++seq}`

/** Open a database, one public and one private document and one work item. */
function seed(db: MatterDb): { readonly shared: string; readonly secret: string; readonly item: string } {
  const shared = createDocument(db, OWNER, { requestId: req(), kind: "doc", source: "matter", title: "公开规范", md: "共享正文" })
  const secret = createDocument(db, OWNER, { requestId: req(), kind: "doc", source: "matter", title: "私有方案", md: "机密正文", visibility: "private" })
  const item = createIssue(db, OWNER, { requestId: req(), title: "工单", issueType: "task", md: "工单正文" })
  return { shared: shared.id, secret: secret.id, item: item.id }
}

/** Mount the real host entry on a fresh context. */
function mounted(): { readonly ctx: Context; readonly db: MatterDb; readonly ids: ReturnType<typeof seed> } {
  const dir = mkdtempSync(join(tmpdir(), "matter-references-remote-"))
  dirs.push(dir)
  const ctx = new Context()
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
  const ids = seed(db)
  ctx.provide("matterDb", db)
  apply(ctx, { workspaceId: "WS-1" })
  return { ctx, db, ids }
}

/** Read the namespace as a scoped invocation. */
function scoped(ctx: Context, invocation: RemoteInvocation): ReferencesRemoteService {
  return ctx.extend({ invocation }).get("matterReferences") as ReferencesRemoteService
}

describe("identityOf", () => {
  it("maps absent and owner invocations to the deployment owner", () => {
    expect(identityOf(undefined, OWNER)).toEqual({ actor: OWNER, role: "owner" })
    expect(identityOf(invocationWith({ kind: "owner" }), OWNER)).toEqual({ actor: OWNER, role: "owner" })
    expect(identityOf(invocationWith(undefined), OWNER)).toEqual({ actor: OWNER, role: "owner" })
  })

  it("maps a matter-member principal to a member actor in its own workspace with its own role", () => {
    const invocation = invocationWith({ kind: "matter-member", memberId: "USR-7", workspaceId: "WS-9", role: "viewer" })
    expect(identityOf(invocation, OWNER)).toEqual({
      actor: { kind: "member", actorId: "USR-7", workspaceId: "WS-9" },
      role: "viewer",
    })
  })

  it("answers undefined for any other principal kind", () => {
    for (const principal of [{ kind: "service" }, { kind: "browser" }, "member", { kind: "matter-member" }]) {
      const identity = identityOf(invocationWith(principal), OWNER)
      if (principal !== null && typeof principal === "object" && (principal as { kind?: string }).kind === "matter-member") {
        // A malformed member principal still never escalates: its missing fields are not filled from the fallback.
        expect(identity?.role).toBeUndefined()
        expect(identity?.actor).not.toEqual(OWNER)
      } else {
        expect(identity).toBeUndefined()
      }
    }
  })
})

describe("ReferencesRemoteService", () => {
  it("publishes the namespace and renders a document tree over the wire without storage fields", async () => {
    const { ctx, db, ids } = mounted()
    expect(ctx.reflect.get("matterReferences")).toBeInstanceOf(ReferencesRemoteService)
    const remote = ctx.reflect.get("matterReferences") as ReferencesRemoteService
    const view = await remote.documentReferences(ids.shared)
    expect(view).toMatchObject({ status: "ok", id: ids.shared, title: "公开规范", contentStatus: "ok" })
    if (view.status !== "ok") return
    expect(view.nodes).toMatchObject([{ kind: "paragraph", inline: [{ kind: "text", text: "共享正文" }] }])
    const wire = JSON.stringify(view)
    for (const field of ["blocks", "blocksJson", "\"md\"", "contentRev", "deletedAt", "workspaceId"]) {
      expect(wire).not.toContain(field)
    }
    db.close()
  })

  it("reads the principal of every invocation instead of trusting the actor context", async () => {
    const { ctx, db, ids } = mounted()
    const member = (role: string, workspaceId = "WS-1", memberId = "USR-2") =>
      scoped(ctx, invocationWith({ kind: "matter-member", memberId, workspaceId, role }))

    expect(await member("viewer").documentReferences(ids.shared)).toMatchObject({ status: "ok", title: "公开规范" })
    expect(await member("member").documentReferences(ids.secret)).toEqual({ status: "unavailable" })
    expect(await member("viewer").documentReferences(ids.secret)).toEqual({ status: "unavailable" })
    expect(await member("admin").documentReferences(ids.secret)).toMatchObject({ status: "ok", title: "私有方案" })
    expect(await member("viewer", "WS-2").documentReferences(ids.shared)).toEqual({ status: "unavailable" })
    expect(await member("viewer", "WS-2").issueReferences(ids.item)).toEqual({ status: "unavailable" })
    expect(await member("viewer").issueReferences(ids.item)).toMatchObject({ status: "ok", title: "工单", issueStatus: "backlog" })
    // The owner principal and a bare in-process call both see the private document.
    expect(await scoped(ctx, invocationWith({ kind: "owner" })).documentReferences(ids.secret)).toMatchObject({ status: "ok" })
    expect(await scoped(ctx, invocationWith(undefined)).documentReferences(ids.secret)).toMatchObject({ status: "ok" })
    db.close()
  })

  it("answers unavailable for unknown principals and for principals with a missing role or workspace", async () => {
    const { ctx, db, ids } = mounted()
    for (const principal of [{ kind: "service" }, { kind: "browser" }, { kind: "matter-member" }, { kind: "matter-member", memberId: "USR-2", workspaceId: "WS-1" }]) {
      const remote = scoped(ctx, invocationWith(principal))
      expect(await remote.documentReferences(ids.secret)).toEqual({ status: "unavailable" })
      expect(await remote.documentReferences(ids.shared)).toEqual({ status: "unavailable" })
      expect(await remote.issueReferences(ids.item)).toEqual({ status: "unavailable" })
    }
    db.close()
  })

  it("treats a throwing resolver as an unavailable caller", async () => {
    const { db, ids } = mounted()
    const throwing: ReferencesCallerResolver = () => { throw new Error("identity store offline") }
    const remote = new ReferencesRemoteService(new Context(), new ReferencesService(db), throwing)
    expect(await remote.documentReferences(ids.secret)).toEqual({ status: "unavailable" })
    expect(await remote.issueReferences(ids.item)).toEqual({ status: "unavailable" })
    // A resolver that returns undefined takes the same path.
    const missing = new ReferencesRemoteService(new Context(), new ReferencesService(db), () => undefined)
    expect(await missing.documentReferences(ids.shared)).toEqual({ status: "unavailable" })
    expect(await missing.issueReferences(ids.item)).toEqual({ status: "unavailable" })
    db.close()
  })

  it("keeps the unavailable payload free of target content", async () => {
    const { ctx, db, ids } = mounted()
    const remote = scoped(ctx, invocationWith({ kind: "matter-member", memberId: "USR-2", workspaceId: "WS-1", role: "viewer" }))
    const privateResult = await remote.documentReferences(ids.secret)
    expect(privateResult).toEqual({ status: "unavailable" })
    expect(JSON.stringify(privateResult)).not.toContain("私有方案")
    expect(JSON.stringify(privateResult)).not.toContain("机密正文")
    db.close()
  })
})
