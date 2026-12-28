import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { parseStoredBlocksWithReport } from "@matter/blocks"
import { createDocument } from "@matter/document"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, MatterDb } from "@matter/storage"
import { DocumentService } from "../src/index.ts"

const dirs: string[] = []
const actor: ActorContext = { kind: "owner", actorId: "owner", workspaceId: "ws-1" }
const caller = { actor }

function db(): MatterDb {
  const dir = mkdtempSync(join(tmpdir(), "matter-document-controller-"))
  dirs.push(dir)
  return openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: actor.workspaceId })
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("DocumentService", () => {
  it("creates flat documents and renders them without hierarchy", () => {
    const handle = db()
    const service = new DocumentService(handle)
    const folder = service.create(caller, { requestId: "r1", kind: "folder", source: "matter", title: "规范" })
    const doc = service.create(caller, {
      requestId: "r2", kind: "doc", source: "matter", title: "架构", parentId: folder.id, md: "# 架构",
    })

    expect(doc.status).toBe("proposed")
    expect(doc.visibility).toBe("workspace")
    expect(doc.path).toBe(`/${doc.id}`)
    const tree = service.tree(caller)
    expect(tree).toHaveLength(2)
    expect(tree.every(node => node.children.length === 0)).toBe(true)
    expect(tree.map(node => node.document.id)).toEqual([folder.id, doc.id])
    handle.close()
  })

  it("keeps the block tree off list and detail reads", () => {
    const handle = db()
    const service = new DocumentService(handle)
    const doc = service.create(caller, { requestId: "r1", kind: "doc", source: "matter", title: "a", md: "正文" })

    const listJson = JSON.stringify(service.list(caller))
    const detailJson = JSON.stringify(service.get(caller, doc.id))
    const treeJson = JSON.stringify(service.tree(caller))
    for (const payload of [listJson, detailJson, treeJson]) {
      expect(payload).not.toContain("blocks")
      expect(payload).not.toContain("blocksJson")
    }
    expect(JSON.parse(service.getForEditor(caller, doc.id).blocksJson)).toHaveLength(1)
    handle.close()
  })

  it("reads drifted stored blocks through the compat reader while the write channel stays strict", () => {
    const handle = db()
    const service = new DocumentService(handle)
    const doc = service.create(caller, { requestId: "r1", kind: "doc", source: "matter", title: "兼容读", md: "正文" })
    const envelope = {
      blocksVersion: 1,
      blocks: [
        { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "保留" }], schemaVersion: 2 },
        { id: "u1", rev: 1, type: "futureWidget", payload: 1 },
        { id: "d1", rev: 1, type: "divider" },
      ],
    }
    handle.transaction(tx => {
      tx.documents.updateContent(doc.id, 1, { md: "正文", blocks: envelope } as never, Date.now())
    })

    const editor = service.getForEditor(caller, doc.id)
    const parsed = parseStoredBlocksWithReport(JSON.parse(editor.blocksJson))
    expect(parsed.blocks).toEqual([
      { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "保留" }] },
      { id: "d1", rev: 1, type: "divider" },
    ])
    expect(parsed.diagnostics).toEqual([
      { path: "$[0]", kind: "unknown-field", blockType: "paragraph", fields: ["schemaVersion"] },
      { path: "$[1]", kind: "unknown-type", blockType: "futureWidget" },
    ])

    // Writing drifted or unknown blocks is still rejected before it reaches storage.
    expect(() => service.updateContent(caller, {
      documentId: doc.id,
      baseContentRev: 2,
      blocksJson: JSON.stringify([{ id: "p1", rev: 1, type: "paragraph", inline: [], schemaVersion: 2 }]),
    })).toThrow()
    expect(() => service.updateContent(caller, {
      documentId: doc.id,
      baseContentRev: 2,
      blocksJson: JSON.stringify([{ id: "u1", rev: 1, type: "futureWidget" }]),
    })).toThrow()
    handle.close()
  })

  it("exposes repository modification time separately from the stored write time", () => {
    const handle = db()
    const service = new DocumentService(handle)
    const repo = createDocument(handle, actor, {
      requestId: "repo-1",
      kind: "doc",
      source: "repo",
      title: "架构",
      repoId: "matter-v3",
      repoPath: "docs/architecture.md",
      contentHash: "sha256-abc",
      repoModifiedAt: 1_735_000_000_123,
    }, { now: () => 1_800_000_000_000 })
    const matter = service.create(caller, { requestId: "matter-1", kind: "doc", source: "matter", title: "自建", md: "正文" })

    expect(service.list(caller).find(entry => entry.id === repo.id)).toMatchObject({
      source: "repo",
      repoModifiedAt: 1_735_000_000_123,
      updatedAt: 1_800_000_000_000,
    })
    const detail = service.get(caller, repo.id)
    expect(detail).toMatchObject({ repoModifiedAt: 1_735_000_000_123, updatedAt: 1_800_000_000_000 })
    expect(JSON.parse(JSON.stringify(detail))).toHaveProperty("repoModifiedAt", 1_735_000_000_123)
    expect(service.get(caller, matter.id)).not.toHaveProperty("repoModifiedAt")
    handle.close()
  })

  it("writes body and metadata through separate revisions", () => {
    const handle = db()
    const service = new DocumentService(handle)
    const doc = service.create(caller, { requestId: "r1", kind: "doc", source: "matter", title: "旧" })

    const renamed = service.update(caller, { documentId: doc.id, baseRev: 1, patch: { title: "新" } })
    expect(renamed.rev).toBe(2)
    expect(renamed.contentRev).toBe(1)

    const written = service.updateContent(caller, { documentId: doc.id, baseContentRev: 1, md: "## 标题" })
    expect(written.contentRev).toBe(2)
    expect(written.rev).toBe(2)
    handle.close()
  })

  it("rejects non-null parent moves, supports sort-only moves, and deletes only the current document", () => {
    const handle = db()
    const service = new DocumentService(handle)
    const a = service.create(caller, { requestId: "r1", kind: "doc", source: "matter", title: "a" })
    const b = service.create(caller, { requestId: "r2", kind: "doc", source: "matter", title: "b" })
    const doc = service.create(caller, { requestId: "r3", kind: "doc", source: "matter", title: "d", md: "正文" })

    expect(() => service.move(caller, { documentId: doc.id, baseRev: doc.rev, parentId: a.id }))
      .toThrowError(expect.objectContaining({ code: "document/tree-removed" }))
    const sorted = service.move(caller, { documentId: doc.id, baseRev: doc.rev, parentId: null, sortKey: "99999999" })
    expect(sorted.sortKey).toBe("99999999")

    expect(service.rebuildMd(caller, doc.id)).toBe(false)
    expect(service.delete(caller, { documentId: a.id, mode: "cascade" })).toBe(1)
    expect(service.get(caller, b.id).title).toBe("b")
    expect(service.get(caller, doc.id).title).toBe("d")
    handle.close()
  })

  it("refuses a stale revision and validates status and visibility", () => {
    const handle = db()
    const service = new DocumentService(handle)
    const outer = service.create(caller, { requestId: "r1", kind: "doc", source: "matter", title: "o" })

    expect(() => service.update(caller, { documentId: outer.id, baseRev: 99, patch: { title: "x" } }))
      .toThrowError(expect.objectContaining({ code: "storage/conflict" }))
    expect(() => service.update(caller, { documentId: outer.id, baseRev: outer.rev, patch: { status: "bogus" as never } }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => service.update(caller, { documentId: outer.id, baseRev: outer.rev, patch: { visibility: "inherit" as never } }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    handle.close()
  })
})

describe("DocumentService relations and activity diffs", () => {
  it("adds, lists both directions, deduplicates and removes document relations", () => {
    const handle = db()
    const service = new DocumentService(handle)
    const a = service.create(caller, { requestId: "ra", kind: "doc", source: "matter", title: "A" })
    const b = service.create(caller, { requestId: "rb", kind: "doc", source: "matter", title: "B" })
    expect(() => service.addRelation(caller, { documentId: a.id, targetDocumentId: a.id }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))

    const relation = service.addRelation(caller, { documentId: a.id, targetDocumentId: b.id, description: "参见" })
    expect(relation).toMatchObject({ documentId: a.id, targetDocumentId: b.id, targetTitle: "B", relationType: "related", description: "参见", origin: "manual" })
    const duplicate = service.addRelation(caller, { documentId: b.id, targetDocumentId: a.id })
    expect(duplicate.id).toBe(relation.id)

    const fromA = service.listRelations(caller, a.id)
    expect(fromA.documents.map(item => item.targetDocumentId)).toEqual([b.id])
    const fromB = service.listRelations(caller, b.id)
    expect(fromB.documents.map(item => item.targetDocumentId)).toEqual([a.id])
    expect(service.getActivity(caller, { documentId: b.id }).items.map(item => item.eventType)).toContain("document/linked")

    expect(service.removeRelation(caller, { relationId: relation.id, documentId: b.id })).toBe(true)
    expect(service.listRelations(caller, a.id).documents).toEqual([])
    expect(service.getActivity(caller, { documentId: a.id }).items.map(item => item.eventType)).toContain("document/unlinked")
    handle.close()
  })

  it("records real field differences and resolves author names", () => {
    const handle = db()
    const service = new DocumentService(handle, () => 1000)
    const doc = service.create(caller, { requestId: "rd", kind: "doc", source: "matter", title: "旧", status: "proposed" })
    const updated = service.update(caller, {
      documentId: doc.id,
      baseRev: doc.rev,
      patch: { status: "implemented", labels: ["评审"] },
    })
    expect(updated.status).toBe("implemented")
    const activity = service.getActivity(caller, { documentId: doc.id, limit: 5 })
    const changed = activity.items.find(item => item.eventType === "document/changed")
    const payload = JSON.parse(changed?.payloadJson ?? "{}") as { fields?: Record<string, unknown> }
    expect(payload.fields).toMatchObject({
      status: { from: "proposed", to: "implemented" },
      labels: { from: [], to: ["评审"] },
    })
    expect(payload.fields).not.toHaveProperty("title")
    handle.close()
  })
})

describe("DocumentService labels and tier", () => {
  it("round-trips labels and docTier through create, update and reads", () => {
    const handle = db()
    const service = new DocumentService(handle)
    const doc = service.create(caller, {
      requestId: "r-labels",
      kind: "doc",
      source: "repo",
      title: "计划",
      repoId: "matter-v3",
      repoPath: "docs/plan.md",
      docTier: "plan",
      labels: ["评审"],
      md: "正文",
    })
    expect(doc.labels).toEqual(["评审"])
    expect(doc.docTier).toBe("plan")
    expect(service.get(caller, doc.id).labels).toEqual(["评审"])

    const updated = service.update(caller, {
      documentId: doc.id,
      baseRev: doc.rev,
      patch: { labels: ["交付物", "评审"] },
    })
    expect(updated.labels).toEqual(["交付物", "评审"])
    expect(updated.contentRev).toBe(doc.contentRev)
    handle.close()
  })
})

describe("DocumentService activity and links", () => {
  it("returns newest-first document activity and linked work-item summaries", () => {
    const handle = db()
    const service = new DocumentService(handle)
    const doc = service.create(caller, { requestId: "r-1", kind: "doc", source: "matter", title: "规范", md: "正文" })
    service.update(caller, { documentId: doc.id, baseRev: doc.rev, patch: { title: "规范 v2" } })

    const activity = service.getActivity(caller, { documentId: doc.id, limit: 10 })
    expect(activity.items.length).toBeGreaterThanOrEqual(2)
    expect(activity.items[0]?.eventType).toBe("document/changed")
    expect(activity.items[0]?.source).toBe("matter")

    handle.transaction((tx) => {
      tx.links.add({ issueId: "ISS-9", documentId: doc.id, role: "deliverable", createdBy: "owner", createdAt: 5 })
    })
    expect(service.listLinks(caller, doc.id)).toEqual([
      { documentId: doc.id, issueId: "ISS-9", role: "deliverable", createdAt: 5 },
    ])

    handle.transaction((tx) => {
      tx.users.insert({ id: "USR-9", email: "alice@example.test", name: "Alice", createdAt: 1 })
      tx.activity.append({
        entityKind: "document", entityId: doc.id, event: "comment/created", actorId: "USR-9", at: 600,
        uid: "comment/created:CMT-1", payload: { commentId: "CMT-1", md: "文档评论" },
      })
    })
    const withComment = service.getActivity(caller, { documentId: doc.id, limit: 10 })
    const comment = withComment.items.find(item => item.eventType === "comment/created")
    expect(comment).toMatchObject({ kind: "comment", actorId: "USR-9", actorName: "Alice" })
    expect(JSON.parse(comment?.payloadJson ?? "{}")).toEqual({ commentId: "CMT-1", md: "文档评论" })
    handle.close()
  })
})

describe("DocumentService paging and trashed links", () => {
  it("returns newest activity first and pages older rows beyond 1000 events", () => {
    const handle = db()
    const service = new DocumentService(handle)
    const doc = service.create(caller, { requestId: "r-activity", kind: "doc", source: "matter", title: "活动" })
    handle.transaction((tx) => {
      for (let index = 0; index < 1100; index += 1) {
        tx.activity.append({
          entityKind: "document",
          entityId: doc.id,
          event: `bulk/${String(index)}`,
          actorId: actor.actorId,
          at: 1000 + index,
          uid: `bulk-${String(index)}`,
        })
      }
    })
    const first = service.getActivity(caller, { documentId: doc.id, limit: 3 })
    expect(first.items.map((item) => item.eventType)).toEqual(["bulk/1099", "bulk/1098", "bulk/1097"])
    expect(first.nextBeforeSeq).toBe(first.items[2]?.seq)
    const second = service.getActivity(caller, { documentId: doc.id, limit: 2, beforeSeq: first.nextBeforeSeq })
    expect(second.items.map((item) => item.eventType)).toEqual(["bulk/1096", "bulk/1095"])
    handle.close()
  })

  it("does not leak title or status of a trashed work item through listLinks", () => {
    const handle = db()
    const service = new DocumentService(handle)
    const doc = service.create(caller, { requestId: "r-links", kind: "doc", source: "matter", title: "链接" })
    handle.transaction((tx) => {
      tx.issues.insert({
        id: "ISS-1", workspaceId: actor.workspaceId, title: "被删单", status: "todo", issueType: "task",
        sortKey: "0001", createdBy: actor.actorId, createdAt: 1,
      })
      tx.links.add({ issueId: "ISS-1", documentId: doc.id, role: "reference", createdBy: actor.actorId, createdAt: 2 })
      tx.issues.setDeleted("ISS-1", 3, 3)
    })
    expect(service.listLinks(caller, doc.id)).toEqual([
      { documentId: doc.id, issueId: "ISS-1", role: "reference", createdAt: 2 },
    ])
    handle.close()
  })
})
