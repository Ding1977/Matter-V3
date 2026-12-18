import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, EntityEdgeRecord, MatterDb } from "@matter/storage"
import { createDocument } from "@matter/document"
import {
  createIssue,
  linkDocument,
  restoreIssue,
  trashIssue,
  unlinkDocument,
  updateIssue,
  updateIssueContent,
  type CreateIssueInput,
} from "../src/index.ts"

const dirs: string[] = []
let counter = 0
const actor: ActorContext = { kind: "member", actorId: "mem-1", workspaceId: "ws-1" }
const request = () => `req-${String(++counter)}`

function db(): MatterDb {
  const dir = mkdtempSync(join(tmpdir(), "matter-issue-refs-"))
  dirs.push(dir)
  return openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: actor.workspaceId, now: () => 1_000 })
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function edgesOf(handle: MatterDb, sourceKind: "document" | "issue", sourceId: string): readonly EntityEdgeRecord[] {
  return handle.read(tx => tx.edges.listBySource(actor.workspaceId, sourceKind, sourceId))
}

describe("work item content writes refresh derived edges", () => {
  it("derives docRef, issueRef, inline matter links and external URLs when an item is created", () => {
    const handle = db()
    const issue = createIssue(handle, actor, {
      requestId: request(), title: "接入登录", issueType: "feature",
      md: "见 [规范](matter://doc/DOC-2#b-2)、[另一个工单](matter://issue/ISS-7#comment%201) 和 [在线](https://EXAMPLE.com:443/guide/#Sec%20A)。\n",
    })
    const edges = edgesOf(handle, "issue", issue.id)
    expect(edges).toHaveLength(3)
    const byTarget = (kind: string, id: string) => edges.find(edge => edge.targetKind === kind && edge.targetId === id)
    expect(byTarget("document", "DOC-2")).toMatchObject({ anchor: "b-2", origin: "link", authorText: "规范" })
    expect(byTarget("issue", "ISS-7")).toMatchObject({ anchor: "comment 1", origin: "link", authorText: "另一个工单" })
    expect(byTarget("url", "https://example.com/guide")).toMatchObject({ anchor: "Sec A", origin: "link", authorText: "在线" })
    for (const edge of edges) {
      expect(edge).toMatchObject({ workspaceId: "ws-1", sourceKind: "issue", sourceId: issue.id, line: 0 })
      expect(edge.locator).not.toBe("")
      expect(edge.snippet).toContain(edge.authorText)
    }
    expect(edges.map(edge => edge.ordinal)).toEqual([0, 1, 2])
    handle.close()
  })

  it("derives docRef and issueRef blocks and skips a syncedBlock itself", () => {
    const handle = db()
    const issue = createIssue(handle, actor, {
      requestId: request(), title: "块", issueType: "task",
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
    const edges = edgesOf(handle, "issue", issue.id)
    expect(edges.map(edge => [edge.locator, edge.origin, edge.targetKind, edge.targetId, edge.ordinal]).sort()).toEqual([
      ["dref", "docRef", "document", "DOC-9", 0],
      ["inside", "link", "document", "DOC-4", 0],
      ["iref", "issueRef", "issue", "ISS-3", 0],
    ])
    expect(edges.some(edge => edge.locator === "sync" || edge.targetId === "ISS-1")).toBe(false)
    handle.close()
  })

  it("drops links from an item to itself", () => {
    const handle = db()
    const issue = createIssue(handle, actor, {
      requestId: request(), title: "自己", issueType: "task",
      blocks: [
        { id: "ref", rev: 1, type: "issueRef", ref: "ISS-1" },
        { id: "p", rev: 1, type: "paragraph", inline: [{ type: "link", href: "matter://issue/ISS-1", children: [{ type: "text", text: "自己" }] }] },
        { id: "q", rev: 1, type: "paragraph", inline: [{ type: "link", href: "matter://issue/ISS-2", children: [{ type: "text", text: "别的" }] }] },
      ],
    })
    expect(issue.id).toBe("ISS-1")
    expect(edgesOf(handle, "issue", issue.id).map(edge => [edge.targetKind, edge.targetId])).toEqual([["issue", "ISS-2"]])
    handle.close()
  })

  it("replaces old edges when content changes and leaves other sources alone", () => {
    const handle = db()
    const doc = createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "规范", md: "见 [别的](matter://doc/DOC-7) 。" })
    const docBefore = edgesOf(handle, "document", doc.id)
    const issue = createIssue(handle, actor, { requestId: request(), title: "工单", issueType: "task", md: "先看 [旧](matter://doc/DOC-2) 。" })
    expect(edgesOf(handle, "issue", issue.id)).toHaveLength(1)

    const updated = updateIssueContent(handle, actor, {
      issueId: issue.id, baseContentRev: issue.contentRev, channel: { md: "现在看 [新目标](matter://issue/ISS-5#x) 。" },
    })
    const edges = edgesOf(handle, "issue", issue.id)
    expect(edges).toHaveLength(1)
    expect(edges[0]).toMatchObject({ targetKind: "issue", targetId: "ISS-5", anchor: "x", authorText: "新目标" })
    expect(edges.some(edge => edge.targetId === "DOC-2")).toBe(false)
    expect(updated.contentRev).toBe(issue.contentRev + 1)
    expect(edgesOf(handle, "document", doc.id)).toEqual(docBefore)
    handle.close()
  })

  it("clears edges when the new content has no references and when a rejected revision writes none", () => {
    const handle = db()
    const issue = createIssue(handle, actor, { requestId: request(), title: "工单", issueType: "task", md: "先看 [旧](https://x.test/a) 。" })
    expect(edgesOf(handle, "issue", issue.id)).toHaveLength(1)
    updateIssueContent(handle, actor, { issueId: issue.id, baseContentRev: issue.contentRev, channel: { md: "纯文字，没有引用。" } })
    expect(edgesOf(handle, "issue", issue.id)).toEqual([])
    expect(() => updateIssueContent(handle, actor, { issueId: issue.id, baseContentRev: issue.contentRev, channel: { md: "看 [新的](https://x.test/b) 。" } })).toThrow()
    expect(edgesOf(handle, "issue", issue.id)).toEqual([])
    handle.close()
  })

  it("keeps edges when only metadata changes", () => {
    const handle = db()
    const issue = createIssue(handle, actor, { requestId: request(), title: "工单", issueType: "task", md: "先看 [目标](matter://doc/DOC-2) 。" })
    const before = edgesOf(handle, "issue", issue.id)
    updateIssue(handle, actor, { issueId: issue.id, baseRev: issue.rev, patch: { title: "改名" } })
    expect(edgesOf(handle, "issue", issue.id)).toEqual(before)
    handle.close()
  })
})

describe("trash, restore and replay", () => {
  it("clears edges on trash and restores them on restore", () => {
    const handle = db()
    const issue = createIssue(handle, actor, { requestId: request(), title: "工单", issueType: "task", md: "见 [规范](matter://doc/DOC-2#b-2) 和 [在线](https://x.test/a/) 。" })
    const before = edgesOf(handle, "issue", issue.id)
    expect(before).toHaveLength(2)

    trashIssue(handle, actor, { issueId: issue.id })
    expect(edgesOf(handle, "issue", issue.id)).toEqual([])

    restoreIssue(handle, actor, { issueId: issue.id })
    expect(edgesOf(handle, "issue", issue.id)).toEqual(before)
    handle.close()
  })

  it("keeps another item's edges across a trash and restore", () => {
    const handle = db()
    const doc = createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "规范", md: "见 [别的](matter://issue/ISS-1) 。" })
    const issue = createIssue(handle, actor, { requestId: request(), title: "工单", issueType: "task", md: "见 [规范](matter://doc/DOC-1) 。" })
    const docBefore = edgesOf(handle, "document", doc.id)
    const issueBefore = edgesOf(handle, "issue", issue.id)
    expect(docBefore).toHaveLength(1)
    expect(issueBefore).toHaveLength(1)
    trashIssue(handle, actor, { issueId: issue.id })
    expect(edgesOf(handle, "document", doc.id)).toEqual(docBefore)
    expect(edgesOf(handle, "issue", issue.id)).toEqual([])
    restoreIssue(handle, actor, { issueId: issue.id })
    expect(edgesOf(handle, "document", doc.id)).toEqual(docBefore)
    expect(edgesOf(handle, "issue", issue.id)).toEqual(issueBefore)
    handle.close()
  })

  it("replaying a create request returns the same item without duplicating its edges", () => {
    const handle = db()
    const requestId = request()
    const input: CreateIssueInput = { requestId, title: "工单", issueType: "task", md: "见 [规范](matter://doc/DOC-2) 。" }
    const first = createIssue(handle, actor, input)
    const before = edgesOf(handle, "issue", first.id)
    expect(before).toHaveLength(1)
    const second = createIssue(handle, actor, input)
    expect(second.id).toBe(first.id)
    expect(edgesOf(handle, "issue", first.id)).toEqual(before)
    expect(handle.read(tx => tx.edges.list(actor.workspaceId))).toHaveLength(1)
    handle.close()
  })
})

describe("declared links and derived edges stay separate", () => {
  it("linkDocument and unlinkDocument do not create or remove derived edges", () => {
    const handle = db()
    const doc = createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "规范" })
    const issue = createIssue(handle, actor, { requestId: request(), title: "工单", issueType: "task", md: "见 [规范](matter://doc/DOC-1) 。" })
    const before = edgesOf(handle, "issue", issue.id)
    expect(before).toHaveLength(1)

    linkDocument(handle, actor, { issueId: issue.id, documentId: doc.id, role: "deliverable" })
    expect(handle.read(tx => tx.links.list(issue.id)).map(link => [link.documentId, link.role])).toEqual([[doc.id, "deliverable"]])
    expect(edgesOf(handle, "issue", issue.id)).toEqual(before)
    expect(handle.read(tx => tx.edges.listByTarget(actor.workspaceId, "document", doc.id))).toHaveLength(1)

    unlinkDocument(handle, actor, { issueId: issue.id, documentId: doc.id, role: "deliverable" })
    expect(handle.read(tx => tx.links.list(issue.id))).toEqual([])
    expect(edgesOf(handle, "issue", issue.id)).toEqual(before)
    handle.close()
  })

  it("works without a document backlink: a work item pointing at a missing target still records its own edge", () => {
    const handle = db()
    const issue = createIssue(handle, actor, { requestId: request(), title: "工单", issueType: "task", md: "见 [尚未创建](matter://doc/DOC-404#h) 。" })
    expect(edgesOf(handle, "issue", issue.id).map(edge => [edge.targetKind, edge.targetId, edge.anchor])).toEqual([["document", "DOC-404", "h"]])
    handle.close()
  })
})
