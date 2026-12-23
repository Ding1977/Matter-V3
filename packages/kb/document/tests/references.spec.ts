import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, EntityEdgeRecord, MatterDb } from "@matter/storage"
import { refreshDocumentMarkdownEdges } from "@matter/references"
import {
  createDocument,
  deleteDocument,
  moveDocument,
  rebuildDocumentMd,
  updateDocumentContent,
  updateDocumentMeta,
} from "../src/index.ts"

const dirs: string[] = []
let counter = 0
const actor: ActorContext = { kind: "member", actorId: "mem-1", workspaceId: "ws-1" }
const request = () => `req-${String(++counter)}`

function db(): MatterDb {
  const dir = mkdtempSync(join(tmpdir(), "matter-document-refs-"))
  dirs.push(dir)
  return openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: actor.workspaceId, now: () => 1_000 })
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function edgesOf(handle: MatterDb, sourceKind: "document" | "issue", sourceId: string): readonly EntityEdgeRecord[] {
  return handle.read(tx => tx.edges.listBySource(actor.workspaceId, sourceKind, sourceId))
}

describe("document content writes refresh derived edges", () => {
  it("derives edges when a document is created from Markdown", () => {
    const handle = db()
    const doc = createDocument(handle, actor, {
      requestId: request(), kind: "doc", source: "matter", title: "规范",
      md: "见 [交付计划](matter://doc/DOC-2#b-2)、[工单](matter://issue/ISS-7#comment%201) 和 [在线](https://EXAMPLE.com:443/guide/#Sec%20A)。\n",
    })
    const edges = edgesOf(handle, "document", doc.id)
    expect(edges).toHaveLength(3)
    const byTarget = (kind: string, id: string) => edges.find(edge => edge.targetKind === kind && edge.targetId === id)
    expect(byTarget("document", "DOC-2")).toMatchObject({ anchor: "b-2", origin: "link", authorText: "交付计划" })
    expect(byTarget("issue", "ISS-7")).toMatchObject({ anchor: "comment 1", origin: "link", authorText: "工单" })
    expect(byTarget("url", "https://example.com/guide")).toMatchObject({ anchor: "Sec A", origin: "link", authorText: "在线" })
    for (const edge of edges) {
      expect(edge).toMatchObject({ workspaceId: "ws-1", sourceKind: "document", sourceId: doc.id, line: 0 })
      expect(edge.locator).not.toBe("")
      expect(edge.snippet).toContain(edge.authorText)
    }
    expect(edges.map(edge => edge.ordinal)).toEqual([0, 1, 2])
    expect(new Set(edges.map(edge => edge.locator)).size).toBe(1)
    handle.close()
  })

  it("derives docRef, issueRef and syncedBlock rules from a block write", () => {
    const handle = db()
    const doc = createDocument(handle, actor, {
      requestId: request(), kind: "doc", source: "matter", title: "块",
      blocks: [
        { id: "dref", rev: 1, type: "docRef", ref: "DOC-9" },
        { id: "iref", rev: 1, type: "issueRef", ref: "ISS-3" },
        {
          id: "sync", rev: 1, type: "syncedBlock", ref: "ISS-1", children: [
            { id: "inside", rev: 1, type: "paragraph", inline: [{ type: "link", href: "matter://doc/DOC-4", children: [{ type: "text", text: "里面的" }] }] },
          ],
        },
      ],
    })
    const edges = edgesOf(handle, "document", doc.id)
    // Stored rows are ordered by (locator, ordinal); ids here are not in insertion order.
    expect(edges.map(edge => [edge.locator, edge.origin, edge.targetKind, edge.targetId, edge.ordinal]).sort()).toEqual([
      ["dref", "docRef", "document", "DOC-9", 0],
      ["inside", "link", "document", "DOC-4", 0],
      ["iref", "issueRef", "issue", "ISS-3", 0],
    ])
    expect(edges.some(edge => edge.locator === "sync" || edge.targetId === "ISS-1")).toBe(false)
    handle.close()
  })

  it("replaces old edges when content changes and leaves other sources alone", () => {
    const handle = db()
    const other = createDocument(handle, actor, {
      requestId: request(), kind: "doc", source: "matter", title: "别的",
      md: "[别人家的目标](matter://doc/DOC-9)\n",
    })
    const doc = createDocument(handle, actor, {
      requestId: request(), kind: "doc", source: "matter", title: "源",
      md: "[旧目标](matter://doc/DOC-2)\n",
    })
    const otherBefore = edgesOf(handle, "document", other.id)
    const updated = updateDocumentContent(handle, actor, {
      documentId: doc.id, baseContentRev: doc.contentRev, channel: { md: "见 [新目标](matter://issue/ISS-5#x) 的说明。\n" },
    })
    const edges = edgesOf(handle, "document", doc.id)
    expect(edges).toHaveLength(1)
    expect(edges[0]).toMatchObject({ targetKind: "issue", targetId: "ISS-5", anchor: "x", authorText: "新目标" })
    expect(edges.some(edge => edge.targetId === "DOC-2")).toBe(false)
    expect(edgesOf(handle, "document", other.id)).toEqual(otherBefore)
    expect(updated.contentRev).toBe(doc.contentRev + 1)
    handle.close()
  })

  it("clears edges when the new content has no references", () => {
    const handle = db()
    const doc = createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "源", md: "先看 [目标](matter://doc/DOC-2) 。\n" })
    expect(edgesOf(handle, "document", doc.id)).toHaveLength(1)
    updateDocumentContent(handle, actor, { documentId: doc.id, baseContentRev: 1, channel: { md: "纯文字，没有引用。\n" } })
    expect(edgesOf(handle, "document", doc.id)).toEqual([])
    handle.close()
  })

  it("refreshes edges when rebuildDocumentMd rewrites Markdown, and leaves them alone when nothing changed", () => {
    const handle = db()
    const doc = createDocument(handle, actor, {
      requestId: request(), kind: "doc", source: "matter", title: "源",
      blocks: [
        { id: "p", rev: 1, type: "paragraph", inline: [{ type: "link", href: "matter://doc/DOC-2#head", children: [{ type: "text", text: "链接" }] }] },
      ],
    })
    const before = edgesOf(handle, "document", doc.id)
    expect(before).toHaveLength(1)

    // Stored Markdown is stale on purpose while the block tree stays the truth; the rebuild must rewrite the Markdown.
    const blocks = handle.read(tx => tx.documents.get(doc.id))?.blocks
    handle.transaction(tx => tx.documents.updateContent(doc.id, 1, { md: "过期的缓存", blocks }, 2_000))
    const rebuilt = rebuildDocumentMd(handle, actor, { documentId: doc.id })
    expect(rebuilt.changed).toBe(true)
    const afterRebuild = edgesOf(handle, "document", doc.id)
    expect(afterRebuild).toHaveLength(1)
    expect(afterRebuild[0]).toMatchObject({ targetKind: "document", targetId: "DOC-2", anchor: "head", authorText: "链接" })
    expect(afterRebuild[0]?.origin).toBe("link")

    const again = rebuildDocumentMd(handle, actor, { documentId: doc.id })
    expect(again.changed).toBe(false)
    expect(edgesOf(handle, "document", doc.id)).toEqual(afterRebuild)
    handle.close()
  })

  it("creates no edges for a repository document from Markdown and keeps sync-written edges across metadata updates", () => {
    const handle = db()
    const doc = createDocument(handle, actor, {
      requestId: request(), kind: "doc", source: "repo", title: "仓库文档", repoId: "r", repoPath: "docs/a.md",
      md: "# 标题\n\n[甲](matter://doc/DOC-2#b-2)\n[外](https://x.test/a/)\n",
    })
    expect(doc.md).toBeUndefined()
    expect(edgesOf(handle, "document", doc.id)).toEqual([])
    expect(() => updateDocumentContent(handle, actor, {
      documentId: doc.id, baseContentRev: doc.contentRev, channel: { md: "[乙](matter://issue/ISS-1)\n" },
    })).toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))

    handle.transaction(tx => refreshDocumentMarkdownEdges(tx, actor.workspaceId, doc.id, "[甲](matter://doc/DOC-2#b-2)\n[外](https://x.test/a/)\n"))
    const first = edgesOf(handle, "document", doc.id)
    expect(first.map(edge => [edge.line, edge.locator, edge.targetKind, edge.targetId])).toEqual([
      [1, "1", "document", "DOC-2"],
      [2, "2", "url", "https://x.test/a"],
    ])
    updateDocumentMeta(handle, actor, { documentId: doc.id, baseRev: doc.rev, patch: { title: "仓库文档改名" } })
    expect(edgesOf(handle, "document", doc.id)).toEqual(first)
    handle.close()
  })
})

describe("writes that do not change content leave edges alone", () => {
  it("moveDocument keeps every edge of the moved document", () => {
    const handle = db()
    const doc = createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "源", md: "先看 [目标](matter://doc/DOC-9) 。\n" })
    const before = edgesOf(handle, "document", doc.id)
    expect(before).toHaveLength(1)
    const moved = moveDocument(handle, actor, { documentId: doc.id, baseRev: doc.rev, parentId: null, sortKey: "00009999" })
    expect(moved.sortKey).toBe("00009999")
    expect(edgesOf(handle, "document", doc.id)).toEqual(before)
    handle.close()
  })

  it("updateDocumentMeta keeps every edge", () => {
    const handle = db()
    const doc = createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "源", md: "先看 [目标](matter://doc/DOC-9) 。\n" })
    const before = edgesOf(handle, "document", doc.id)
    updateDocumentMeta(handle, actor, { documentId: doc.id, baseRev: doc.rev, patch: { title: "改名" } })
    expect(edgesOf(handle, "document", doc.id)).toEqual(before)
    handle.close()
  })
})

describe("deletion and replay", () => {
  it("deleteDocument clears the edges of the deleted document", () => {
    const handle = db()
    const doc = createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "源", md: "先看 [目标](matter://doc/DOC-9) 。\n" })
    expect(edgesOf(handle, "document", doc.id)).toHaveLength(1)
    expect(deleteDocument(handle, actor, { documentId: doc.id, mode: "cascade" })).toBe(1)
    expect(edgesOf(handle, "document", doc.id)).toEqual([])
    handle.close()
  })

  it("delete only removes the current document's edges and leaves legacy children untouched", () => {
    const handle = db()
    const folder = createDocument(handle, actor, { requestId: request(), kind: "folder", source: "matter", title: "夹子" })
    const child = createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "子", parentId: folder.id, md: "先看 [目标](matter://doc/DOC-9) 。\n" })
    const repodoc = createDocument(handle, actor, {
      requestId: request(), kind: "doc", source: "repo", title: "仓库子文档", parentId: folder.id, repoId: "r", repoPath: "docs/g.md",
    })
    handle.transaction(tx => refreshDocumentMarkdownEdges(tx, actor.workspaceId, repodoc.id, "[外](https://x.test/g)\n"))
    const unrelated = createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "无关", md: "先看 [目标](matter://doc/DOC-8) 。\n" })
    expect(edgesOf(handle, "document", child.id)).toHaveLength(1)
    expect(edgesOf(handle, "document", repodoc.id)).toHaveLength(1)
    expect(deleteDocument(handle, actor, { documentId: folder.id, mode: "cascade" })).toBe(1)
    expect(edgesOf(handle, "document", folder.id)).toEqual([])
    expect(edgesOf(handle, "document", child.id)).toHaveLength(1)
    expect(edgesOf(handle, "document", repodoc.id)).toHaveLength(1)
    expect(edgesOf(handle, "document", unrelated.id)).toHaveLength(1)
    handle.close()
  })

  it("reparent delete clears only the deleted folder and keeps a child's edges", () => {
    const handle = db()
    const folder = createDocument(handle, actor, {
      requestId: request(), kind: "folder", source: "matter", title: "夹子",
    })
    const child = createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "子", parentId: folder.id, md: "先看 [目标](matter://doc/DOC-9) 。\n" })
    const nested = createDocument(handle, actor, { requestId: request(), kind: "folder", source: "matter", title: "里层夹子", parentId: folder.id })
    expect(edgesOf(handle, "document", child.id)).toHaveLength(1)
    expect(deleteDocument(handle, actor, { documentId: folder.id, mode: "reparent" })).toBe(1)
    expect(edgesOf(handle, "document", folder.id)).toEqual([])
    expect(edgesOf(handle, "document", child.id)).toHaveLength(1)
    expect(edgesOf(handle, "document", nested.id)).toEqual([])
    handle.close()
  })

  it("replaying a create request returns the same document without duplicating its edges", () => {
    const handle = db()
    const requestId = request()
    const first = createDocument(handle, actor, { requestId, kind: "doc", source: "matter", title: "源", md: "看 [目标](matter://doc/DOC-9) 。\n" })
    const before = edgesOf(handle, "document", first.id)
    expect(before).toHaveLength(1)
    const second = createDocument(handle, actor, { requestId, kind: "doc", source: "matter", title: "源", md: "看 [目标](matter://doc/DOC-9) 。\n" })
    expect(second.id).toBe(first.id)
    expect(edgesOf(handle, "document", first.id)).toEqual(before)
    expect(handle.read(tx => tx.edges.list(actor.workspaceId))).toHaveLength(1)
    handle.close()
  })
})

describe("failure keeps the old truth", () => {
  it("rejects repository content writes without touching existing edges or the content revision", () => {
    const handle = db()
    const doc = createDocument(handle, actor, {
      requestId: request(), kind: "doc", source: "repo", title: "仓库文档", repoId: "r", repoPath: "docs/a.md",
      contentHash: "sha256-good",
    })
    handle.transaction(tx => refreshDocumentMarkdownEdges(tx, actor.workspaceId, doc.id, "[好的](https://x.test/good)\n"))
    const before = edgesOf(handle, "document", doc.id)
    expect(before).toHaveLength(1)
    expect(() => updateDocumentContent(handle, actor, {
      documentId: doc.id, baseContentRev: doc.contentRev, channel: { md: "[非法](matter://doc/%ZZ)\n" },
    })).toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(edgesOf(handle, "document", doc.id)).toEqual(before)
    const after = handle.read(tx => tx.documents.get(doc.id))
    expect(after?.md).toBeUndefined()
    expect(after?.contentHash).toBe("sha256-good")
    expect(after?.contentRev).toBe(doc.contentRev)
    handle.close()
  })

  it("a rejected content revision writes no edges", () => {
    const handle = db()
    const doc = createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "源", md: "先看 [旧](matter://doc/DOC-2) 。\n" })
    updateDocumentContent(handle, actor, { documentId: doc.id, baseContentRev: doc.contentRev, channel: { md: "先看 [新](matter://doc/DOC-3) 。\n" } })
    const before = edgesOf(handle, "document", doc.id)
    expect(() => updateDocumentContent(handle, actor, {
      documentId: doc.id, baseContentRev: doc.contentRev, channel: { md: "[不该出现](matter://doc/DOC-4)\n" },
    })).toThrow()
    expect(edgesOf(handle, "document", doc.id)).toEqual(before)
    handle.close()
  })
})
