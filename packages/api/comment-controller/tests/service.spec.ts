import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { createIdentityService } from "@matter/identity"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, MatterDb } from "@matter/storage"
import { createTeam } from "@matter/team"
import type { MemberRole } from "@matter/vocab"
import { CommentControllerService, type CommentCaller } from "../src/service.ts"

const dirs: string[] = []
const NOW = Date.parse("2026-12-24T10:00:00+08:00")
const WS = "WS-1"

interface Host {
  readonly db: MatterDb
  readonly service: CommentControllerService
  readonly caller: (userId: string, role: MemberRole) => CommentCaller
}

/**
 * Seed accounts and one visible issue, project and document plus hidden rows.
 * @returns the database, service and caller helper.
 */
function host(): Host {
  const dir = mkdtempSync(join(tmpdir(), "matter-comment-controller-"))
  dirs.push(dir)
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: WS, now: () => NOW })
  const identity = createIdentityService(db, { now: () => NOW })
  identity.createOwner({
    requestId: "setup", email: "owner@example.com", name: "Owner", workspaceSlug: "w", workspaceName: "W", password: "s3cret-pass",
  })
  identity.addMember({ requestId: "alice", workspaceId: WS, email: "alice@example.com", name: "Alice", role: "member" })
  identity.addMember({ requestId: "bob", workspaceId: WS, email: "bob@example.com", name: "Bob", role: "member" })
  db.transaction((tx) => {
    tx.issues.insert({
      id: "ISS-1", workspaceId: WS, title: "Visible", status: "todo", issueType: "task",
      sortKey: "a", createdBy: "USR-2", createdAt: NOW,
    })
    tx.projects.insert({
      id: "PRJ-1", workspaceId: WS, key: "VIS", title: "Visible project", status: "planned", createdAt: NOW,
    })
    tx.projects.insert({
      id: "PRJ-2", workspaceId: WS, key: "TRS", title: "Trashed project", status: "planned", createdAt: NOW,
    })
    tx.projects.update("PRJ-2", 1, { deletedAt: NOW }, NOW)
    tx.documents.insert({
      id: "DOC-1", workspaceId: WS, kind: "doc", source: "matter", path: "/DOC-1",
      sortKey: "a", title: "Visible doc", createdBy: "USR-2", visibility: "workspace", createdAt: NOW,
    })
    tx.documents.insert({
      id: "DOC-2", workspaceId: WS, kind: "doc", source: "matter", path: "/DOC-2",
      sortKey: "b", title: "Private doc", createdBy: "USR-2", visibility: "private", createdAt: NOW,
    })
    tx.documents.insert({
      id: "DOC-3", workspaceId: WS, kind: "doc", source: "matter", path: "/DOC-3",
      sortKey: "c", title: "Trashed doc", createdBy: "USR-2", visibility: "workspace", createdAt: NOW,
    })
    tx.documents.softDelete("DOC-3", NOW)
  })
  const createdTeam = createTeam(db, { kind: "member", actorId: "USR-2", workspaceId: WS }, {
    requestId: "team-1", name: "Private team", visibility: "private",
    members: [{ memberId: "USR-2", role: "lead" }],
  }, { now: () => NOW })
  db.transaction((tx) => {
    tx.issues.insert({
      id: "ISS-TEAM", workspaceId: WS, title: "Team only", status: "todo", issueType: "task",
      sortKey: "b", createdBy: "USR-2", createdAt: NOW, teamId: createdTeam.team.id,
    })
  })
  const visibility = (actor: ActorContext, document: { readonly visibility: string }): boolean =>
    document.visibility !== "private" || actor.kind === "owner" || actor.actorId === "USR-1"
  return {
    db,
    service: new CommentControllerService(db, () => NOW, visibility),
    caller: (userId, role) => ({ actor: { kind: "member", actorId: userId, workspaceId: WS }, role }),
  }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("CommentControllerService", () => {
  it("creates a Markdown comment and lists it with the author name", () => {
    const { db, service, caller } = host()
    const alice = caller("USR-2", "member")
    const created = service.create(alice, {
      requestId: "c1", entityKind: "issue", entityId: "ISS-1", md: "  你好 **世界**  ",
    })
    expect(created).toMatchObject({
      id: "CMT-1", entityKind: "issue", entityId: "ISS-1",
      authorId: "USR-2", authorName: "Alice", md: "你好 **世界**", createdAt: NOW,
    })
    const listed = service.list(alice, "issue", "ISS-1")
    expect(listed).toEqual([created])
    db.close()
  })

  it("writes comment/created activity with markdown and an outbox summary", () => {
    const { db, service, caller } = host()
    service.create(caller("USR-2", "member"), {
      requestId: "c1", entityKind: "issue", entityId: "ISS-1", md: "活动评论",
    })
    const activity = db.read(tx => tx.activity.list("issue", "ISS-1"))
    expect(activity).toContainEqual(expect.objectContaining({
      event: "comment/created", actorId: "USR-2", payload: { commentId: "CMT-1", md: "活动评论" },
    }))
    const outbox = db.read(tx => tx.outbox.since(0)).filter(row => row.type === "comment/created")
    expect(outbox).toHaveLength(1)
    expect(outbox[0]?.payload).toEqual({ commentId: "CMT-1" })
    expect(JSON.stringify(outbox[0]?.payload)).not.toContain("活动评论")
    db.close()
  })

  it("is idempotent on a retried requestId", () => {
    const { db, service, caller } = host()
    const alice = caller("USR-2", "member")
    const request = { requestId: "same", entityKind: "issue", entityId: "ISS-1", md: "一次" } as const
    const first = service.create(alice, request)
    const second = service.create(alice, request)
    expect(second.id).toBe(first.id)
    expect(service.list(alice, "issue", "ISS-1")).toHaveLength(1)
    expect(db.read(tx => tx.activity.list("issue", "ISS-1"))).toHaveLength(1)
    expect(db.read(tx => tx.outbox.since(0)).filter(row => row.type === "comment/created")).toHaveLength(1)
    db.close()
  })

  it("accepts projects and readable documents and hides trashed or private rows", () => {
    const { db, service, caller } = host()
    const bob = caller("USR-3", "member")
    expect(service.create(bob, { requestId: "p1", entityKind: "project", entityId: "PRJ-1", md: "项目评论" })).toMatchObject({ entityKind: "project" })
    expect(service.list(bob, "project", "PRJ-1")).toHaveLength(1)
    expect(() => service.create(bob, { requestId: "p2", entityKind: "project", entityId: "PRJ-2", md: "x" }))
      .toThrowError(expect.objectContaining({ code: "comment/not-found" }))

    expect(service.create(bob, { requestId: "d1", entityKind: "document", entityId: "DOC-1", md: "文档评论" })).toMatchObject({ entityKind: "document" })
    expect(() => service.create(bob, { requestId: "d2", entityKind: "document", entityId: "DOC-2", md: "私密" }))
      .toThrowError(expect.objectContaining({ code: "comment/not-found" }))
    expect(() => service.list(bob, "document", "DOC-2")).toThrowError(expect.objectContaining({ code: "comment/not-found" }))
    expect(() => service.create(bob, { requestId: "d3", entityKind: "document", entityId: "DOC-3", md: "删掉" }))
      .toThrowError(expect.objectContaining({ code: "comment/not-found" }))
    const owner = { actor: { kind: "owner", actorId: "owner", workspaceId: WS } as ActorContext, role: "owner" as const }
    expect(service.create(owner, { requestId: "d4", entityKind: "document", entityId: "DOC-2", md: "所有者可见" })).toMatchObject({ entityKind: "document" })
    db.close()
  })

  it("hides team-scoped entities from non-members", () => {
    const { db, service, caller } = host()
    expect(() => service.list(caller("USR-3", "member"), "issue", "ISS-TEAM"))
      .toThrowError(expect.objectContaining({ code: "comment/not-found" }))
    expect(service.create(caller("USR-2", "member"), { requestId: "t1", entityKind: "issue", entityId: "ISS-TEAM", md: "团队内" }))
      .toMatchObject({ entityKind: "issue", entityId: "ISS-TEAM" })
    db.close()
  })

  it("rejects blank bodies, unknown entity kinds and missing entities", () => {
    const { db, service, caller } = host()
    const alice = caller("USR-2", "member")
    expect(() => service.create(alice, { requestId: "b1", entityKind: "issue", entityId: "ISS-1", md: "   \n " }))
      .toThrowError(expect.objectContaining({ code: "comment/invalid-request" }))
    expect(() => service.create(alice, { requestId: "b2", entityKind: "team", entityId: "TEAM-1", md: "x" }))
      .toThrowError(expect.objectContaining({ code: "comment/invalid-request" }))
    expect(() => service.list(alice, "issue", "ISS-404"))
      .toThrowError(expect.objectContaining({ code: "comment/not-found" }))
    expect(() => service.create(alice, { requestId: "b3", entityKind: "issue", entityId: "ISS-404", md: "x" }))
      .toThrowError(expect.objectContaining({ code: "comment/not-found" }))
    expect(() => service.create(alice, { requestId: "b4", entityKind: "issue", entityId: "ISS-1", md: "- 一\n  - 二" }))
      .toThrowError(expect.objectContaining({ code: "validation/unsupported-markdown" }))
    db.close()
  })
})
