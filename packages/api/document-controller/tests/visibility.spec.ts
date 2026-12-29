import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Context } from "@deepseek-ai/cordis"
import type { RemoteInvocation } from "@deepseek-ai/dsh-typert-protocol"
import { afterEach, describe, expect, it } from "vitest"
import { documentVisible } from "@matter/team"
import { actorOfInvocation } from "@matter/identity"
import { createDocument, getDocument } from "@matter/document"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, DocumentRecord, MatterDb } from "@matter/storage"
import type { MemberRole } from "@matter/vocab"
import { DocumentRemoteService, DocumentService } from "../src/index.ts"

const dirs: string[] = []
const OWNER: ActorContext = { kind: "owner", actorId: "owner", workspaceId: "default" }

/**
 * Visibility rule for one resolved role: the shared document predicate without
 * token scopes, exactly as `host.ts` mounts it.
 * @param db - database handle.
 * @param role - workspace role of the caller.
 * @returns the predicate.
 */
function visibilityFor(db: MatterDb, role: MemberRole): (actor: ActorContext, document: DocumentRecord) => boolean {
  return (actor, document) => {
    if (actor.kind === "owner") return true
    return documentVisible(db, { workspaceId: actor.workspaceId, userId: actor.actorId, role }, document)
  }
}

/**
 * Build one Remote invocation for a member.
 * @param memberId - account id.
 * @returns the invocation.
 */
function invocationOf(memberId: string): RemoteInvocation {
  const controller = new AbortController()
  return {
    request: { namespace: "matterDocuments", method: "list", args: {} },
    service: "matterDocuments",
    peer: {
      id: "peer-1",
      principal: { kind: "matter-member", memberId, workspaceId: "default", role: "member" },
      ctx: undefined as never,
      signal: controller.signal,
    },
    signal: controller.signal,
  } as unknown as RemoteInvocation
}

/**
 * Open a database with two documents: one workspace-visible, one private.
 * @param role - role the host policy should apply.
 * @returns the context, database and remote service.
 */
function host(role: MemberRole | undefined): {
  readonly ctx: Context
  readonly db: MatterDb
  readonly remote: DocumentRemoteService
} {
  const dir = mkdtempSync(join(tmpdir(), "matter-doc-visibility-"))
  dirs.push(dir)
  const ctx = new Context()
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "default" })
  const service = new DocumentService(db, undefined, role === undefined ? undefined : visibilityFor(db, role))
  const remote = new DocumentRemoteService(ctx, service, (invocation) => actorOfInvocation(invocation, OWNER))
  createDocument(db, OWNER, { requestId: "d1", kind: "doc", source: "matter", title: "公开" })
  createDocument(db, OWNER, {
    requestId: "d2", kind: "doc", source: "matter", title: "私有", visibility: "private",
  })
  return { ctx, db, remote }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("document list visibility", () => {
  it("returns everything when the host supplies no predicate", async () => {
    const { db, remote } = host(undefined)
    expect(await remote.list()).toHaveLength(2)
    db.close()
  })

  it("hides a private document from a member without a grant", async () => {
    const { ctx, db } = host("member")
    // A derived Context is what the Gateway hands a Remote method; without it the
    // caller resolves to the owner and every filter is bypassed.
    const scoped = ctx.extend({ invocation: invocationOf("USR-2") }).get("matterDocuments") as DocumentRemoteService
    expect((await scoped.list()).map((row) => row.title)).toEqual(["公开"])
    db.close()
  })

  it("lets the owner read a private document through the same predicate", () => {
    const { db } = host("viewer")
    const service = new DocumentService(db, undefined, visibilityFor(db, "viewer"))
    const titles = service.list({ actor: OWNER }).map((row) => row.title)
    expect(titles).toEqual(["公开", "私有"])
    db.close()
  })

  it("applies the same rule to the tree", async () => {
    const { ctx, db } = host("member")
    const scoped = ctx.extend({ invocation: invocationOf("USR-2") }).get("matterDocuments") as DocumentRemoteService
    const roots = await scoped.tree()
    expect(roots.map((node) => node.document.title)).toEqual(["公开"])
    db.close()
  })

  it("filters flat tree nodes by visibility independent of legacy parents", () => {
    const { db, ctx } = host("viewer")
    const parent = createDocument(db, OWNER, {
      requestId: "p", kind: "folder", source: "matter", title: "私有目录", visibility: "private",
    })
    createDocument(db, OWNER, {
      requestId: "c", kind: "doc", source: "matter", title: "公开子页", parentId: parent.id,
    })
    const service = new DocumentService(db, undefined, visibilityFor(db, "viewer"))
    const tree = service.tree({ actor: { kind: "member", actorId: "USR-2", workspaceId: "default" } })
    expect(tree.map((node) => node.document.title)).toContain("公开子页")
    expect(tree.map((node) => node.document.title)).not.toContain("私有目录")
    expect(tree.every(node => node.children.length === 0)).toBe(true)
    void ctx
    db.close()
  })

  it("omits invisible targets from relations and refuses adding them", () => {
    const { db } = host("member")
    const service = new DocumentService(db, undefined, visibilityFor(db, "member"))
    const visible = createDocument(db, OWNER, { requestId: "v-rel", kind: "doc", source: "matter", title: "公开关联" })
    const privateDoc = createDocument(db, OWNER, {
      requestId: "p-rel", kind: "doc", source: "matter", title: "秘密目标", visibility: "private",
    })
    const member: ActorContext = { kind: "member", actorId: "USR-2", workspaceId: "default" }
    expect(() => service.addRelation({ actor: member }, { documentId: visible.id, targetDocumentId: privateDoc.id }))
      .toThrowError(expect.objectContaining({ code: "storage/not-found" }))
    const relation = service.addRelation({ actor: OWNER }, { documentId: visible.id, targetDocumentId: privateDoc.id })
    expect(service.listRelations({ actor: member }, visible.id).documents).toEqual([])
    expect(service.listRelations({ actor: OWNER }, visible.id).documents.map(item => item.id)).toEqual([relation.id])
    db.close()
  })
})

describe("document write and detail visibility", () => {
  const member: ActorContext = { kind: "member", actorId: "USR-2", workspaceId: "default" }

  it("hides private detail and activity/link reads from a member without a grant", () => {
    const { db } = host("member")
    const service = new DocumentService(db, undefined, visibilityFor(db, "member"))
    const privateDoc = createDocument(db, OWNER, {
      requestId: "p-detail", kind: "doc", source: "matter", title: "私有详情", visibility: "private",
    })
    expect(() => service.get({ actor: member }, privateDoc.id)).toThrowError(expect.objectContaining({ code: "storage/not-found" }))
    expect(() => service.getForEditor({ actor: member }, privateDoc.id)).toThrowError(expect.objectContaining({ code: "storage/not-found" }))
    expect(() => service.getActivity({ actor: member }, { documentId: privateDoc.id })).toThrowError(expect.objectContaining({ code: "storage/not-found" }))
    expect(() => service.listLinks({ actor: member }, privateDoc.id)).toThrowError(expect.objectContaining({ code: "storage/not-found" }))
    db.close()
  })

  it("rejects writes, moves, deletes and relation reads/writes against an invisible document", () => {
    const { db } = host("member")
    const service = new DocumentService(db, undefined, visibilityFor(db, "member"))
    const privateDoc = createDocument(db, OWNER, {
      requestId: "p-write", kind: "doc", source: "matter", title: "私有写", visibility: "private",
    })
    const visible = createDocument(db, OWNER, { requestId: "v-write", kind: "doc", source: "matter", title: "公开" })
    expect(() => service.update({ actor: member }, { documentId: privateDoc.id, baseRev: privateDoc.rev, patch: { title: "改" } }))
      .toThrowError(expect.objectContaining({ code: "storage/not-found" }))
    expect(() => service.updateContent({ actor: member }, { documentId: privateDoc.id, baseContentRev: privateDoc.contentRev, md: "改" }))
      .toThrowError(expect.objectContaining({ code: "storage/not-found" }))
    expect(() => service.move({ actor: member }, { documentId: privateDoc.id, baseRev: privateDoc.rev, parentId: null }))
      .toThrowError(expect.objectContaining({ code: "storage/not-found" }))
    expect(() => service.move({ actor: member }, { documentId: visible.id, baseRev: visible.rev, parentId: privateDoc.id }))
      .toThrowError(expect.objectContaining({ code: "document/tree-removed" }))
    expect(() => service.delete({ actor: member }, { documentId: privateDoc.id, mode: "cascade" }))
      .toThrowError(expect.objectContaining({ code: "storage/not-found" }))
    expect(() => service.rebuildMd({ actor: member }, privateDoc.id))
      .toThrowError(expect.objectContaining({ code: "storage/not-found" }))
    expect(() => service.listRelations({ actor: member }, privateDoc.id))
      .toThrowError(expect.objectContaining({ code: "storage/not-found" }))
    expect(() => service.addRelation({ actor: member }, { documentId: privateDoc.id, targetDocumentId: visible.id }))
      .toThrowError(expect.objectContaining({ code: "storage/not-found" }))
    expect(getDocument(db, "default", privateDoc.id).title).toBe("私有写")
    db.close()
  })
})
