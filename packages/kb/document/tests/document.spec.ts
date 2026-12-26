import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, MatterDb } from "@matter/storage"
import {
  addDocumentRelation,
  createDocument,
  deleteDocument,
  documentTree,
  getDocument,
  listDocumentRelations,
  listDocuments,
  moveDocument,
  removeDocumentRelation,
  rebuildDocumentMd,
  updateDocumentContent,
  updateDocumentMeta,
} from "../src/index.ts"

const dirs: string[] = []
let counter = 0
const actor: ActorContext = { kind: "member", actorId: "mem-1", workspaceId: "ws-1" }
const request = () => `req-${String(++counter)}`

function db(): MatterDb {
  const dir = mkdtempSync(join(tmpdir(), "matter-document-"))
  dirs.push(dir)
  return openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: actor.workspaceId })
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("createDocument", () => {
  it("builds flat stable-id paths, defaults status/visibility, and stores parsed blocks", () => {
    const handle = db()
    const folder = createDocument(handle, actor, { requestId: request(), kind: "folder", source: "matter", title: "规范" })
    const doc = createDocument(handle, actor, {
      requestId: request(),
      kind: "doc",
      source: "matter",
      title: "架构",
      parentId: folder.id,
      md: "## 标题\n\n正文",
    })

    expect(folder.path).toBe(`/${folder.id}`)
    expect(doc.path).toBe(`/${doc.id}`)
    expect(doc.status).toBe("proposed")
    expect(doc.visibility).toBe("workspace")
    expect(doc.parentId).toBeUndefined()
    expect(doc.blocks).toEqual([
      { id: expect.any(String), rev: 1, type: "heading", level: 2, inline: [{ type: "text", text: "标题" }] },
      { id: expect.any(String), rev: 1, type: "paragraph", inline: [{ type: "text", text: "正文" }] },
    ])
    expect(doc.md).toBe("## 标题\n\n正文")
    handle.close()
  })

  it("stores repository documents as pointer rows without blocks or Markdown", () => {
    const handle = db()
    const doc = createDocument(handle, actor, {
      requestId: request(),
      kind: "doc",
      source: "repo",
      title: "决策笔记",
      repoId: "matter-v3",
      repoPath: ".agents/notes/proposed/architecture/x.md",
      contentHash: "sha256-abc",
    })

    expect(doc.source).toBe("repo")
    expect(doc.blocks).toBeUndefined()
    expect(doc.md).toBeUndefined()
    expect(doc.contentHash).toBe("sha256-abc")
    handle.close()
  })

  it("stores the repository file modification time on repo documents and rejects it for matter documents", () => {
    const handle = db()
    const doc = createDocument(handle, actor, {
      requestId: request(),
      kind: "doc",
      source: "repo",
      title: "架构",
      repoId: "matter-v3",
      repoPath: "docs/architecture.md",
      contentHash: "sha256-abc",
      repoModifiedAt: 1_735_000_000_123.9,
    })
    expect(doc.repoModifiedAt).toBe(1_735_000_000_123)
    expect(getDocument(handle, actor.workspaceId, doc.id).repoModifiedAt).toBe(1_735_000_000_123)
    expect(() => createDocument(handle, actor, {
      requestId: request(),
      kind: "doc",
      source: "matter",
      title: "自建",
      repoModifiedAt: 1,
    })).toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => createDocument(handle, actor, {
      requestId: request(),
      kind: "doc",
      source: "repo",
      title: "坏时间",
      repoId: "matter-v3",
      repoPath: "docs/bad.md",
      repoModifiedAt: -1,
    })).toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    handle.close()
  })

  it("ignores Markdown supplied for a repository document and indexes only its title", () => {
    const handle = db()
    const doc = createDocument(handle, actor, {
      requestId: request(),
      kind: "doc",
      source: "repo",
      title: "仓库规范",
      repoId: "matter-v3",
      repoPath: "docs/architecture.md",
      contentHash: "sha256-abc",
      md: "# 笔记\n\n<details>保留</details>",
    })

    expect(doc.source).toBe("repo")
    expect(doc.blocks).toBeUndefined()
    expect(doc.md).toBeUndefined()
    expect(handle.read(tx => tx.documents.get(doc.id))?.md).toBeUndefined()
    expect(handle.read(tx => tx.search.search("仓库规")).map(hit => hit.entityId)).toEqual([doc.id])
    expect(handle.read(tx => tx.search.search("保留"))).toEqual([])
    handle.close()
  })

  it("rejects a folder with content, a repo document without a path, and mixed channels", () => {
    const handle = db()
    expect(() => createDocument(handle, actor, { requestId: request(), kind: "folder", source: "matter", title: "f", md: "x" }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => createDocument(handle, actor, { requestId: request(), kind: "doc", source: "repo", title: "r", md: "x" }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => createDocument(handle, actor, {
      requestId: request(), kind: "doc", source: "matter", title: "m", md: "x", blocks: [],
    })).toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    handle.close()
  })

  it("replays a repeated request id", () => {
    const handle = db()
    const id = request()
    const first = createDocument(handle, actor, { requestId: id, kind: "folder", source: "matter", title: "f" })
    const second = createDocument(handle, actor, { requestId: id, kind: "folder", source: "matter", title: "f" })
    expect(second.id).toBe(first.id)
    expect(listDocuments(handle, "ws-1")).toHaveLength(1)
    handle.close()
  })

  it("ignores legacy parent hints and creates a flat document with explicit status/visibility", () => {
    const handle = db()
    const doc = createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "d" })
    const child = createDocument(handle, actor, {
      requestId: request(), kind: "doc", source: "matter", title: "子文档", parentId: doc.id, status: "implemented", visibility: "private",
    })
    expect(child.parentId).toBeUndefined()
    expect(child.path).toBe(`/${child.id}`)
    expect(child.status).toBe("implemented")
    expect(child.visibility).toBe("private")
    expect(() => createDocument(handle, actor, {
      requestId: request(), kind: "doc", source: "matter", title: "bad", status: "unknown",
    })).toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => createDocument(handle, actor, {
      requestId: request(), kind: "doc", source: "matter", title: "bad", visibility: "inherit",
    })).toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    handle.close()
  })
})

describe("content", () => {
  it("accepts a block write, derives Markdown, and refuses two channels", () => {
    const handle = db()
    const doc = createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "d" })
    const updated = updateDocumentContent(handle, actor, {
      documentId: doc.id,
      baseContentRev: doc.contentRev,
      channel: { blocks: [{ id: "b1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "hi" }] }] },
    })

    expect(updated.contentRev).toBe(2)
    expect(updated.md).toBe("hi")
    expect(() => updateDocumentContent(handle, actor, {
      documentId: doc.id,
      baseContentRev: 2,
      channel: { md: "x", blocks: [] } as never,
    })).toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    handle.close()
  })

  it("refuses content writes on a repository document and a stale content revision", () => {
    const handle = db()
    const repo = createDocument(handle, actor, {
      requestId: request(), kind: "doc", source: "repo", title: "r", repoId: "repo", repoPath: "a.md",
    })
    expect(() => updateDocumentContent(handle, actor, {
      documentId: repo.id,
      baseContentRev: repo.contentRev,
      channel: { blocks: [] },
    })).toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => updateDocumentContent(handle, actor, {
      documentId: repo.id,
      baseContentRev: repo.contentRev,
      channel: { md: "# 新正文" },
    })).toThrowError(expect.objectContaining({ code: "storage/invalid-request", message: expect.stringContaining("repository-owned") }))

    const doc = createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "d" })
    updateDocumentContent(handle, actor, { documentId: doc.id, baseContentRev: 1, channel: { md: "a" } })
    expect(() => updateDocumentContent(handle, actor, { documentId: doc.id, baseContentRev: 1, channel: { md: "b" } }))
      .toThrowError(expect.objectContaining({ code: "storage/conflict" }))
    handle.close()
  })

  it("rebuilds drifted Markdown from the block truth", () => {
    const handle = db()
    const doc = createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "d", md: "## 标题" })
    const tampered = handle.transaction(tx => tx.documents.updateContent(doc.id, doc.contentRev, { md: "被改坏的 md", blocks: doc.blocks }, Date.now()))
    expect(tampered.md).toBe("被改坏的 md")

    const result = rebuildDocumentMd(handle, actor, { documentId: doc.id })
    expect(result.changed).toBe(true)
    expect(result.document.md).toBe("## 标题")
    expect(rebuildDocumentMd(handle, actor, { documentId: doc.id }).changed).toBe(false)
    handle.close()
  })
})

describe("move", () => {
  it("rejects a non-null parent and updates only sortKey for a root move", () => {
    const handle = db()
    const a = createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "a" })
    const b = createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "b" })
    expect(() => moveDocument(handle, actor, { documentId: a.id, baseRev: a.rev, parentId: b.id }))
      .toThrowError(expect.objectContaining({ code: "document/tree-removed" }))
    const sorted = moveDocument(handle, actor, { documentId: a.id, baseRev: a.rev, parentId: null, sortKey: "00009999" })
    expect(sorted.sortKey).toBe("00009999")
    expect(sorted.path).toBe(`/${a.id}`)
    const unchanged = moveDocument(handle, actor, { documentId: a.id, baseRev: sorted.rev, parentId: null })
    expect(unchanged.rev).toBe(sorted.rev)
    handle.close()
  })
})

describe("delete", () => {
  it("deletes only the current document and ignores legacy cascade/reparent modes", () => {
    const handle = db()
    const parent = createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "p" })
    const child = createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "c", parentId: parent.id })
    const other = createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "o", parentId: parent.id })

    expect(deleteDocument(handle, actor, { documentId: parent.id, mode: "cascade" })).toBe(1)
    expect(listDocuments(handle, "ws-1").map(node => node.id)).toEqual([child.id, other.id])
    expect(deleteDocument(handle, actor, { documentId: child.id, mode: "reparent" })).toBe(1)
    expect(listDocuments(handle, "ws-1").map(node => node.id)).toEqual([other.id])
    handle.close()
  })
})

describe("reads", () => {
  it("renders a flat compatibility tree and scopes reads to the workspace", () => {
    const handle = db()
    const folder = createDocument(handle, actor, { requestId: request(), kind: "folder", source: "matter", title: "f" })
    createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "d", parentId: folder.id })

    const tree = documentTree(handle, "ws-1")
    expect(tree).toHaveLength(2)
    expect(tree.every(node => node.children.length === 0)).toBe(true)
    expect(documentTree(handle, "ws-2")).toEqual([])
    expect(() => getDocument(handle, "ws-2", folder.id)).toThrowError(expect.objectContaining({ code: "storage/not-found" }))
    handle.close()
  })

  it("bumps the metadata revision without touching the content revision", () => {
    const handle = db()
    const doc = createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "旧" })
    const renamed = updateDocumentMeta(handle, actor, { documentId: doc.id, baseRev: doc.rev, patch: { title: "新" } })
    expect(renamed.rev).toBe(doc.rev + 1)
    expect(renamed.contentRev).toBe(doc.contentRev)
    handle.close()
  })
})

describe("document labels", () => {
  it("normalizes labels on create and metadata update without touching contentRev", () => {
    const handle = db()
    const doc = createDocument(handle, actor, {
      requestId: request(),
      kind: "doc",
      source: "matter",
      title: "规范",
      md: "# 规范",
      labels: [" 评审 ", "设计", "评审"],
    })

    expect(doc.labels).toEqual(["评审", "设计"])
    expect(doc.contentRev).toBe(1)

    const labeled = updateDocumentMeta(handle, actor, {
      documentId: doc.id,
      baseRev: doc.rev,
      patch: { labels: ["交付物"] },
    })

    expect(labeled.labels).toEqual(["交付物"])
    expect(labeled.contentRev).toBe(doc.contentRev)
    expect(labeled.rev).toBe(doc.rev + 1)
    expect(getDocument(handle, actor.workspaceId, doc.id).labels).toEqual(["交付物"])

    const cleared = updateDocumentMeta(handle, actor, {
      documentId: doc.id,
      baseRev: labeled.rev,
      patch: { labels: [] },
    })
    expect(cleared.labels).toEqual([])
    expect(cleared.contentRev).toBe(doc.contentRev)

    expect(() => updateDocumentMeta(handle, actor, {
      documentId: doc.id,
      baseRev: cleared.rev,
      patch: { labels: ["   "] },
    })).toThrow(/must not be blank/)
    handle.close()
  })
})

describe("document relations, status and metadata diffs", () => {
  it("adds undirected relations, rejects self-links, and records linked/unlinked activity", () => {
    const handle = db()
    const a = createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "A" })
    const b = createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "B" })
    expect(() => addDocumentRelation(handle, actor, { documentId: a.id, targetDocumentId: a.id }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    const relation = addDocumentRelation(handle, actor, {
      documentId: a.id, targetDocumentId: b.id, relationType: "references", description: " 参见 ",
    })
    expect(relation).toMatchObject({ sourceId: a.id, targetId: b.id, relationType: "references", description: "参见", origin: "manual" })
    expect(addDocumentRelation(handle, actor, { documentId: b.id, targetDocumentId: a.id, relationType: "references" }).id).toBe(relation.id)
    expect(listDocumentRelations(handle, "ws-1", b.id).map(view => view.other.id)).toEqual([a.id])
    expect(handle.read(tx => tx.activity.listNewest("document", b.id, { limit: 10 })).map(row => row.event)).toContain("document/linked")
    expect(removeDocumentRelation(handle, actor, { relationId: relation.id, documentId: b.id })).toBe(true)
    expect(listDocumentRelations(handle, "ws-1", a.id)).toEqual([])
    expect(removeDocumentRelation(handle, actor, { relationId: relation.id })).toBe(false)
    handle.close()
  })

  it("validates status, records real field diffs, and clears docTier/lifecycle with null", () => {
    const handle = db()
    const doc = createDocument(handle, actor, {
      requestId: request(), kind: "doc", source: "repo", title: "笔记", repoId: "r", repoPath: "docs/x.md",
      docTier: "subsystems", lifecycle: "proposed", status: "proposed",
    })
    expect(() => updateDocumentMeta(handle, actor, { documentId: doc.id, baseRev: doc.rev, patch: { status: "nope" } }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => updateDocumentMeta(handle, actor, { documentId: doc.id, baseRev: doc.rev, patch: { status: null as never } }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))

    const updated = updateDocumentMeta(handle, actor, {
      documentId: doc.id,
      baseRev: doc.rev,
      patch: { status: "implemented", lifecycle: null, docTier: null, labels: ["评审"] },
    })
    expect(updated.status).toBe("implemented")
    expect(updated.lifecycle).toBeUndefined()
    expect(updated.docTier).toBeUndefined()
    const changed = handle.read(tx => tx.activity.listNewest("document", doc.id, { limit: 5 }))[0]
    const payload = changed?.payload as { fields?: Record<string, { from: unknown; to: unknown }> }
    expect(payload.fields).toMatchObject({
      status: { from: "proposed", to: "implemented" },
      lifecycle: { from: "proposed", to: null },
      docTier: { from: "subsystems", to: null },
      labels: { from: [], to: ["评审"] },
    })
    expect(payload.fields).not.toHaveProperty("title")
    handle.close()
  })

  it("refreshes repoModifiedAt and records the field diff without changing updatedAt semantics", () => {
    const handle = db()
    const created = createDocument(handle, actor, {
      requestId: request(), kind: "doc", source: "repo", title: "笔记", repoId: "r", repoPath: "docs/x.md",
      repoModifiedAt: 1_735_000_000_000,
    }, { now: () => 5_000 })
    expect(created.updatedAt).toBe(5_000)

    const updated = updateDocumentMeta(handle, actor, {
      documentId: created.id,
      baseRev: created.rev,
      patch: { repoModifiedAt: 1_735_000_100_456 },
    }, { now: () => 9_000 })
    expect(updated.repoModifiedAt).toBe(1_735_000_100_456)
    expect(updated.updatedAt).toBe(9_000)
    const changed = handle.read(tx => tx.activity.listNewest("document", created.id, { limit: 5 }))[0]
    const payload = changed?.payload as { fields?: Record<string, { from: unknown; to: unknown }> }
    expect(payload.fields).toMatchObject({ repoModifiedAt: { from: 1_735_000_000_000, to: 1_735_000_100_456 } })

    const cleared = updateDocumentMeta(handle, actor, {
      documentId: created.id,
      baseRev: updated.rev,
      patch: { repoModifiedAt: null },
    })
    expect(cleared.repoModifiedAt).toBeUndefined()
    handle.close()
  })
})
