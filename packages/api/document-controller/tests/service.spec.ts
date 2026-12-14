import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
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
  it("creates a tree and renders it", () => {
    const handle = db()
    const service = new DocumentService(handle)
    const folder = service.create(caller, { requestId: "r1", kind: "folder", source: "matter", title: "规范" })
    service.create(caller, {
      requestId: "r2", kind: "doc", source: "matter", title: "架构", parentId: folder.id, md: "# 架构",
    })

    const tree = service.tree(caller)
    expect(tree).toHaveLength(1)
    expect(tree[0]?.children).toHaveLength(1)
    expect(tree[0]?.children[0]?.document.path).toBe(`/${folder.id}/DOC-2`)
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

  it("moves a node, rebuilds Markdown, and deletes with a mode", () => {
    const handle = db()
    const service = new DocumentService(handle)
    const a = service.create(caller, { requestId: "r1", kind: "folder", source: "matter", title: "a" })
    const b = service.create(caller, { requestId: "r2", kind: "folder", source: "matter", title: "b" })
    const doc = service.create(caller, { requestId: "r3", kind: "doc", source: "matter", title: "d", parentId: a.id, md: "正文" })

    const moved = service.move(caller, { documentId: a.id, baseRev: 1, parentId: b.id })
    expect(moved.path).toBe(`/${b.id}/${a.id}`)
    expect(service.get(caller, doc.id).path).toBe(`/${b.id}/${a.id}/${doc.id}`)

    expect(service.rebuildMd(caller, doc.id)).toBe(false)
    expect(service.delete(caller, { documentId: a.id, mode: "cascade" })).toBe(2)
    handle.close()
  })

  it("refuses a stale revision and an invalid move", () => {
    const handle = db()
    const service = new DocumentService(handle)
    const outer = service.create(caller, { requestId: "r1", kind: "folder", source: "matter", title: "o" })
    const inner = service.create(caller, { requestId: "r2", kind: "folder", source: "matter", title: "i", parentId: outer.id })

    expect(() => service.move(caller, { documentId: outer.id, baseRev: outer.rev, parentId: inner.id }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => service.update(caller, { documentId: outer.id, baseRev: 99, patch: { title: "x" } }))
      .toThrowError(expect.objectContaining({ code: "storage/conflict" }))
    handle.close()
  })
})
