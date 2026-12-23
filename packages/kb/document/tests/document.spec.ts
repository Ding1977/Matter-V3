import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, MatterDb } from "@matter/storage"
import {
  createDocument,
  deleteDocument,
  documentTree,
  getDocument,
  listDocuments,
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
  const dir = mkdtempSync(join(tmpdir(), "matter-document-"))
  dirs.push(dir)
  return openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: actor.workspaceId })
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("createDocument", () => {
  it("builds stable-id paths and stores parsed blocks for a matter document", () => {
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
    expect(doc.path).toBe(`/${folder.id}/${doc.id}`)
    expect(doc.blocks).toEqual([
      { id: expect.any(String), rev: 1, type: "heading", level: 2, inline: [{ type: "text", text: "标题" }] },
      { id: expect.any(String), rev: 1, type: "paragraph", inline: [{ type: "text", text: "正文" }] },
    ])
    expect(doc.md).toBe("## 标题\n\n正文")
    handle.close()
  })

  it("stores repository documents without blocks", () => {
    const handle = db()
    const doc = createDocument(handle, actor, {
      requestId: request(),
      kind: "doc",
      source: "repo",
      title: "决策笔记",
      repoId: "matter-v3",
      repoPath: ".agents/notes/proposed/architecture/x.md",
      md: "# 笔记\n\n<details>保留</details>",
    })

    expect(doc.source).toBe("repo")
    expect(doc.blocks).toBeUndefined()
    expect(doc.md).toContain("<details>")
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

  it("nests documents under another document and refuses to exceed the depth limit", () => {
    const handle = db()
    const doc = createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "d" })
    const child = createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "子文档", parentId: doc.id })
    expect(child.parentId).toBe(doc.id)
    expect(child.path).toBe(`/${doc.id}/${child.id}`)

    let parentId: string | undefined
    for (let depth = 0; depth < 8; depth += 1) {
      const folder = createDocument(handle, actor, {
        requestId: request(), kind: "folder", source: "matter", title: `f${String(depth)}`, parentId,
      })
      parentId = folder.id
    }
    expect(() => createDocument(handle, actor, { requestId: request(), kind: "folder", source: "matter", title: "deep", parentId }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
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

  it("refuses blocks on a repository document and a stale content revision", () => {
    const handle = db()
    const repo = createDocument(handle, actor, {
      requestId: request(), kind: "doc", source: "repo", title: "r", repoId: "repo", repoPath: "a.md", md: "# a",
    })
    expect(() => updateDocumentContent(handle, actor, {
      documentId: repo.id,
      baseContentRev: repo.contentRev,
      channel: { blocks: [] },
    })).toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))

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
  it("rewrites the whole subtree path", () => {
    const handle = db()
    const a = createDocument(handle, actor, { requestId: request(), kind: "folder", source: "matter", title: "a" })
    const b = createDocument(handle, actor, { requestId: request(), kind: "folder", source: "matter", title: "b" })
    const doc = createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "d", parentId: a.id })

    const moved = moveDocument(handle, actor, { documentId: a.id, baseRev: a.rev, parentId: b.id })
    const nested = getDocument(handle, "ws-1", doc.id)
    expect(moved.path).toBe(`/${b.id}/${a.id}`)
    expect(nested.path).toBe(`/${b.id}/${a.id}/${doc.id}`)
    handle.close()
  })

  it("refuses a cycle and a move past the depth limit", () => {
    const handle = db()
    const outer = createDocument(handle, actor, { requestId: request(), kind: "folder", source: "matter", title: "o" })
    const inner = createDocument(handle, actor, { requestId: request(), kind: "folder", source: "matter", title: "i", parentId: outer.id })

    expect(() => moveDocument(handle, actor, { documentId: outer.id, baseRev: outer.rev, parentId: inner.id }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => moveDocument(handle, actor, { documentId: outer.id, baseRev: outer.rev, parentId: outer.id }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    handle.close()
  })

  it("moves a root node back to the root", () => {
    const handle = db()
    const a = createDocument(handle, actor, { requestId: request(), kind: "folder", source: "matter", title: "a" })
    const child = createDocument(handle, actor, { requestId: request(), kind: "folder", source: "matter", title: "c", parentId: a.id })
    const moved = moveDocument(handle, actor, { documentId: child.id, baseRev: child.rev, parentId: null })
    expect(moved.path).toBe(`/${child.id}`)
    expect(moved.parentId).toBeUndefined()
    handle.close()
  })
})

describe("delete", () => {
  it("cascades a subtree and reparents children when asked", () => {
    const handle = db()
    const parent = createDocument(handle, actor, { requestId: request(), kind: "folder", source: "matter", title: "p" })
    const child = createDocument(handle, actor, { requestId: request(), kind: "folder", source: "matter", title: "c", parentId: parent.id })
    const grandchild = createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "g", parentId: child.id })

    expect(deleteDocument(handle, actor, { documentId: child.id, mode: "cascade" })).toBe(2)
    expect(listDocuments(handle, "ws-1").map(node => node.id)).toEqual([parent.id])

    const other = createDocument(handle, actor, { requestId: request(), kind: "folder", source: "matter", title: "o", parentId: parent.id })
    createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "d", parentId: other.id })
    deleteDocument(handle, actor, { documentId: other.id, mode: "reparent" })
    const remaining = listDocuments(handle, "ws-1").filter(node => node.kind === "doc")
    expect(remaining[0]?.parentId).toBe(parent.id)
    expect(grandchild.id).not.toBe(remaining[0]?.id)
    handle.close()
  })
})

describe("reads", () => {
  it("renders a tree and scopes reads to the workspace", () => {
    const handle = db()
    const folder = createDocument(handle, actor, { requestId: request(), kind: "folder", source: "matter", title: "f" })
    createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "d", parentId: folder.id })

    const tree = documentTree(handle, "ws-1")
    expect(tree).toHaveLength(1)
    expect(tree[0]?.children).toHaveLength(1)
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

describe("document reparent delete", () => {
  it("rewrites full descendant paths when reparenting a nested subtree", () => {
    const handle = db()
    const root = createDocument(handle, actor, { requestId: request(), kind: "folder", source: "matter", title: "根" })
    const middle = createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "中间", parentId: root.id })
    const leaf = createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "叶", parentId: middle.id })
    const deep = createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "深", parentId: leaf.id })

    deleteDocument(handle, actor, { documentId: middle.id, mode: "reparent" })

    expect(getDocument(handle, actor.workspaceId, leaf.id)).toMatchObject({ parentId: root.id, path: `/${root.id}/${leaf.id}` })
    expect(getDocument(handle, actor.workspaceId, deep.id)).toMatchObject({ parentId: leaf.id, path: `/${root.id}/${leaf.id}/${deep.id}` })
    handle.close()
  })
})
