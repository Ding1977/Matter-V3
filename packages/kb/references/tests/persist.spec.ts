import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import type { Block, InlineNode } from "@matter/blocks"
import { openMatterDb } from "@matter/storage-sqlite"
import type { DocumentRecord, EntityEdgeRecord, IssueRecord, MatterDb, MatterTransaction } from "@matter/storage"
import {
  clearDocumentEdges,
  clearIssueEdges,
  documentEdges,
  edgesFromBlocks,
  edgesFromMarkdown,
  issueEdges,
  rebuildWorkspaceEdges,
  refreshDocumentEdges,
  refreshDocumentMarkdownEdges,
  refreshIssueEdges,
} from "../src/index.ts"

const dirs: string[] = []

function open(now: () => number = () => 1_000): MatterDb {
  const dir = mkdtempSync(join(tmpdir(), "matter-references-"))
  dirs.push(dir)
  return openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1", now })
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const text = (value: string): InlineNode => ({ type: "text", text: value })
const link = (href: string, label: string): InlineNode => ({ type: "link", href, children: [text(label)] })

function paragraph(id: string, inline: readonly InlineNode[]): Block {
  return { id, rev: 1, type: "paragraph", inline: [...inline] }
}

/** Two documents and one issue that point at something, plus one quiet row of each kind. */
function seedSourceBlocks(suffix = ""): { readonly docBlocks: readonly Block[]; readonly issueBlocks: readonly Block[] } {
  return {
    docBlocks: [
      paragraph("p1", [link(`matter://doc/DOC-2${suffix}#b-2`, "目标文档"), text(" 与 "), link("https://x.test/a#Sec%20A", "外部")]),
      { id: "ref", rev: 1, type: "issueRef", ref: `ISS-1${suffix}` },
    ],
    issueBlocks: [
      { id: "dref", rev: 1, type: "docRef", ref: `DOC-1${suffix}` },
      paragraph("p2", [link(`matter://doc/DOC-1${suffix}`, "文档"), link("https://x.test/b", "外部二")]),
    ],
  }
}

function insertDoc(tx: MatterTransaction, id: string, overrides: { workspaceId?: string; source?: string; blocks?: unknown; md?: string; kind?: string; parentId?: string; deletedAt?: number; title?: string } = {}): void {
  const workspaceId = overrides.workspaceId ?? "WS-1"
  const source = overrides.source ?? "matter"
  const repo = source === "repo"
  tx.documents.insert({
    id,
    workspaceId,
    kind: overrides.kind ?? "doc",
    source,
    path: `/${id}`,
    sortKey: id,
    title: `标题 ${id}`,
    createdBy: "mem-1",
    visibility: "inherit",
    createdAt: 1_000,
    ...(overrides.parentId === undefined ? {} : { parentId: overrides.parentId }),
    ...(overrides.blocks === undefined ? {} : { blocks: overrides.blocks }),
    ...(overrides.md === undefined ? {} : { md: overrides.md }),
    ...(repo ? { repoId: "r", repoPath: `docs/${id}.md` } : {}),
  })
  if (overrides.deletedAt !== undefined) tx.documents.softDelete(id, overrides.deletedAt)
}

function insertIssue(tx: MatterTransaction, id: string, overrides: { workspaceId?: string; blocks?: unknown; md?: string; deletedAt?: number } = {}): void {
  tx.issues.insert({
    id,
    workspaceId: overrides.workspaceId ?? "WS-1",
    title: `工单 ${id}`,
    status: "todo",
    issueType: "task",
    sortKey: id,
    createdBy: "mem-1",
    createdAt: 1_000,
    ...(overrides.blocks === undefined ? {} : { blocks: overrides.blocks }),
    ...(overrides.md === undefined ? {} : { md: overrides.md }),
  })
  if (overrides.deletedAt !== undefined) tx.issues.setDeleted(id, overrides.deletedAt, overrides.deletedAt)
}

/** Seed a workspace where every kind of source exists, including rows that must contribute nothing. */
function seedWorkspace(tx: MatterTransaction, workspaceId = "WS-1", suffix = ""): void {
  const { docBlocks, issueBlocks } = seedSourceBlocks(suffix)
  insertDoc(tx, `DOC-1${suffix}`, { workspaceId, blocks: docBlocks })
  insertDoc(tx, `DOC-2${suffix}`, { workspaceId, source: "repo", md: `[甲](matter://doc/DOC-1${suffix}#h)\n[外](https://x.test/c/)\n` })
  refreshDocumentMarkdownEdges(tx, workspaceId, `DOC-2${suffix}`, `[甲](matter://doc/DOC-1${suffix}#h)\n[外](https://x.test/c/)\n`)
  insertDoc(tx, `DOC-3${suffix}`, { workspaceId, kind: "folder" })
  insertDoc(tx, `DOC-4${suffix}`, { workspaceId, blocks: docBlocks, deletedAt: 500 })
  insertIssue(tx, `ISS-1${suffix}`, { workspaceId, blocks: issueBlocks })
  insertIssue(tx, `ISS-2${suffix}`, { workspaceId, deletedAt: 600 })
}

describe("rebuildWorkspaceEdges", () => {
  it("writes the edges derived from live managed sources and preserves repository edges", () => {
    const db = open()
    db.transaction(tx => seedWorkspace(tx))
    const repoBefore = db.read(tx => tx.edges.listBySource("WS-1", "document", "DOC-2"))
    const count = db.transaction(tx => rebuildWorkspaceEdges(tx, "WS-1"))
    const edges = db.read(tx => tx.edges.list("WS-1"))
    expect(count).toBe(edges.length)
    expect(edges).toHaveLength(8)
    const doc1 = db.read(tx => tx.documents.get("DOC-1")) as DocumentRecord
    const doc2 = db.read(tx => tx.documents.get("DOC-2")) as DocumentRecord
    const iss1 = db.read(tx => tx.issues.get("ISS-1")) as IssueRecord
    expect(documentEdges(doc2)).toEqual([])
    expect(edges).toEqual([
      ...documentEdges(doc1),
      ...repoBefore,
      ...issueEdges(iss1),
    ] as EntityEdgeRecord[])
    db.close()
  })

  it("gives soft-deleted, folder and empty sources no edges", () => {
    const db = open()
    db.transaction(tx => seedWorkspace(tx))
    db.transaction(tx => rebuildWorkspaceEdges(tx, "WS-1"))
    const edges = db.read(tx => tx.edges.list("WS-1"))
    expect(edges.map(edge => edge.sourceId)).toEqual(["DOC-1", "DOC-1", "DOC-1", "DOC-2", "DOC-2", "ISS-1", "ISS-1", "ISS-1"])
    expect(edges.some(edge => edge.sourceId === "DOC-3" || edge.sourceId === "DOC-4" || edge.sourceId === "ISS-2")).toBe(false)
    db.close()
  })

  it("is idempotent: a second rebuild yields identical rows in the same order", () => {
    const db = open()
    db.transaction(tx => seedWorkspace(tx))
    db.transaction(tx => rebuildWorkspaceEdges(tx, "WS-1"))
    const first = db.read(tx => tx.edges.list("WS-1"))
    const second = db.transaction(tx => rebuildWorkspaceEdges(tx, "WS-1"))
    expect(second).toBe(first.length)
    expect(db.read(tx => tx.edges.list("WS-1"))).toEqual(first)
    db.close()
  })

  it("clears stale edges that no live source supports", () => {
    const db = open()
    db.transaction(tx => seedWorkspace(tx))
    db.transaction(tx => rebuildWorkspaceEdges(tx, "WS-1"))
    db.transaction(tx => {
      tx.edges.insert({
        workspaceId: "WS-1", sourceKind: "document", sourceId: "DOC-1", targetKind: "document", targetId: "DOC-99",
        anchor: "", origin: "link", locator: "ghost", authorText: "旧", snippet: "旧", line: 0, ordinal: 0,
      })
    })
    db.transaction(tx => rebuildWorkspaceEdges(tx, "WS-1"))
    expect(db.read(tx => tx.edges.list("WS-1")).some(edge => edge.targetId === "DOC-99")).toBe(false)
    db.close()
  })

  it("never touches documents, issues, revisions, activity, outbox or id sequences", () => {
    const db = open()
    db.transaction(tx => seedWorkspace(tx))
    const before = db.read(tx => ({
      documents: tx.documents.list("WS-1", { includeDeleted: true }),
      issues: tx.issues.list("WS-1", { includeDeleted: true }),
      docActivity: tx.activity.list("document", "DOC-1"),
      issueActivity: tx.activity.list("issue", "ISS-1"),
      outbox: tx.outbox.since(0),
      head: tx.outbox.head(),
    }))
    expect(before.docActivity).toEqual([])
    expect(before.outbox).toEqual([])
    db.transaction(tx => rebuildWorkspaceEdges(tx, "WS-1"))
    const after = db.read(tx => ({
      documents: tx.documents.list("WS-1", { includeDeleted: true }),
      issues: tx.issues.list("WS-1", { includeDeleted: true }),
      docActivity: tx.activity.list("document", "DOC-1"),
      issueActivity: tx.activity.list("issue", "ISS-1"),
      outbox: tx.outbox.since(0),
      head: tx.outbox.head(),
    }))
    expect(after).toEqual(before)
    // The document sequence still allocates the next number, not one consumed by the rebuild.
    const next = db.transaction(tx => tx.sequences.next("document"))
    const nextIssue = db.transaction(tx => tx.sequences.next("issue"))
    expect(next).toBeGreaterThan(0)
    expect(nextIssue).toBeGreaterThan(0)
    db.close()
  })

  it("does not consume id sequence numbers", () => {
    const db = open()
    db.transaction(tx => seedWorkspace(tx))
    const docNumber = db.transaction(tx => tx.sequences.next("document"))
    const issueNumber = db.transaction(tx => tx.sequences.next("issue"))
    db.transaction(tx => rebuildWorkspaceEdges(tx, "WS-1"))
    db.transaction(tx => rebuildWorkspaceEdges(tx, "WS-1"))
    expect(db.transaction(tx => tx.sequences.next("document"))).toBe(docNumber + 1)
    expect(db.transaction(tx => tx.sequences.next("issue"))).toBe(issueNumber + 1)
    db.close()
  })

  it("leaves every edge of another workspace alone", () => {
    const db = open()
    db.transaction(tx => seedWorkspace(tx, "WS-1"))
    db.transaction(tx => seedWorkspace(tx, "WS-2", "-b"))
    db.transaction(tx => rebuildWorkspaceEdges(tx, "WS-1"))
    db.transaction(tx => rebuildWorkspaceEdges(tx, "WS-2"))
    const other = db.read(tx => tx.edges.list("WS-2"))
    expect(other).toHaveLength(8)
    expect(db.read(tx => tx.edges.list("WS-1")).every(edge => edge.workspaceId === "WS-1")).toBe(true)
    expect(other.every(edge => edge.workspaceId === "WS-2")).toBe(true)
    // WS-2's external links point at the same public URLs; its managed targets carry its own ids.
    for (const edge of other.filter(row => row.targetKind !== "url")) {
      expect(edge.sourceId.endsWith("-b")).toBe(true)
    }
    expect(other.filter(row => row.targetKind === "url").map(row => row.targetId).sort()).toEqual([
      "https://x.test/a", "https://x.test/b", "https://x.test/c",
    ])

    db.transaction(tx => {
      tx.documents.updateContent("DOC-1", 1, { md: "[只剩](https://x.test/only)", blocks: [paragraph("p", [link("https://x.test/only", "只剩")])] }, 2_000)
      rebuildWorkspaceEdges(tx, "WS-1")
    })
    expect(db.read(tx => tx.edges.list("WS-2"))).toEqual(other)
    expect(db.read(tx => tx.edges.list("WS-1")).every(edge => edge.workspaceId === "WS-1")).toBe(true)
    db.close()
  })

  it("ignores rows that were inserted under a different workspace id than the one rebuilt", () => {
    const db = open()
    db.transaction(tx => {
      insertDoc(tx, "DOC-1", { workspaceId: "WS-1", blocks: seedSourceBlocks().docBlocks })
      insertDoc(tx, "DOC-2", { workspaceId: "WS-2", blocks: seedSourceBlocks().docBlocks })
    })
    db.transaction(tx => rebuildWorkspaceEdges(tx, "WS-1"))
    expect(db.read(tx => tx.edges.list("WS-2"))).toEqual([])
    expect(db.read(tx => tx.edges.list("WS-1")).map(edge => edge.sourceId)).toEqual(["DOC-1", "DOC-1", "DOC-1"])
    db.close()
  })

  it("ignores stored repository Markdown, including malformed text, during a rebuild", () => {
    const db = open()
    db.transaction(tx => {
      insertDoc(tx, "DOC-1", { blocks: seedSourceBlocks().docBlocks })
      insertDoc(tx, "DOC-2", { source: "repo", md: "[好的](https://x.test/ok)\n" })
    })
    db.transaction(tx => rebuildWorkspaceEdges(tx, "WS-1"))
    const before = db.read(tx => tx.edges.list("WS-1"))
    expect(before).toHaveLength(3)
    expect(before.some(edge => edge.sourceId === "DOC-2")).toBe(false)

    // Stored Markdown on a repository row is never parsed by the rebuild, so a
    // malformed escape there cannot break or wipe the managed edges.
    db.transaction(tx => insertDoc(tx, "DOC-3", { source: "repo", md: "[非法](matter://doc/%ZZ)\n" }))
    expect(() => db.transaction(tx => rebuildWorkspaceEdges(tx, "WS-1"))).not.toThrow()
    expect(db.read(tx => tx.edges.list("WS-1"))).toEqual(before)
    db.close()
  })

  it("rolls back derived rows together with the caller's business write when the transaction fails", () => {
    const db = open()
    db.transaction(tx => seedWorkspace(tx))
    db.transaction(tx => rebuildWorkspaceEdges(tx, "WS-1"))
    const before = db.read(tx => tx.edges.list("WS-1"))

    expect(() => db.transaction(tx => {
      tx.documents.updateContent("DOC-1", 1, { md: "新", blocks: [paragraph("n", [link("https://x.test/new", "新")])] }, 2_000)
      rebuildWorkspaceEdges(tx, "WS-1")
      throw new Error("after rebuild")
    })).toThrow("after rebuild")
    expect(db.read(tx => tx.edges.list("WS-1"))).toEqual(before)
    expect(db.read(tx => tx.documents.get("DOC-1"))?.contentRev).toBe(1)
    db.close()
  })
})

describe("refreshDocumentMarkdownEdges", () => {
  it("writes edges from candidate Markdown and is idempotent", () => {
    const db = open()
    db.transaction(tx => insertDoc(tx, "DOC-2", { source: "repo" }))
    const md = "[甲](matter://doc/DOC-1#h)\n[外](https://x.test/c/)\n"
    const first = db.transaction(tx => refreshDocumentMarkdownEdges(tx, "WS-1", "DOC-2", md))
    expect(first).toBe(0)
    const afterFirst = db.read(tx => tx.edges.listBySource("WS-1", "document", "DOC-2"))
    expect(afterFirst).toEqual(edgesFromMarkdown("WS-1", "DOC-2", md))
    const second = db.transaction(tx => refreshDocumentMarkdownEdges(tx, "WS-1", "DOC-2", md))
    expect(second).toBe(2)
    expect(db.read(tx => tx.edges.listBySource("WS-1", "document", "DOC-2"))).toEqual(afterFirst)
    db.close()
  })

  it("rolls back when candidate Markdown fails to parse, leaving previous edges intact", () => {
    const db = open()
    db.transaction(tx => {
      insertDoc(tx, "DOC-2", { source: "repo" })
      refreshDocumentMarkdownEdges(tx, "WS-1", "DOC-2", "[好的](https://x.test/ok)\n")
    })
    const before = db.read(tx => tx.edges.listBySource("WS-1", "document", "DOC-2"))
    expect(() => db.transaction(tx => refreshDocumentMarkdownEdges(tx, "WS-1", "DOC-2", "[非法](matter://doc/%ZZ)\n"))).toThrow(URIError)
    expect(db.read(tx => tx.edges.listBySource("WS-1", "document", "DOC-2"))).toEqual(before)
    db.close()
  })

  it("keeps existing repository edges across rebuildWorkspaceEdges, including re-run stability", () => {
    const db = open()
    db.transaction(tx => {
      insertDoc(tx, "DOC-1", { blocks: seedSourceBlocks().docBlocks })
      insertDoc(tx, "DOC-2", { source: "repo", md: "[假](https://x.test/stale)\n" })
      refreshDocumentMarkdownEdges(tx, "WS-1", "DOC-2", "[真](https://x.test/real)\n")
    })
    const repoBefore = db.read(tx => tx.edges.listBySource("WS-1", "document", "DOC-2"))
    expect(repoBefore.map(edge => edge.targetId)).toEqual(["https://x.test/real"])
    db.transaction(tx => rebuildWorkspaceEdges(tx, "WS-1"))
    expect(db.read(tx => tx.edges.listBySource("WS-1", "document", "DOC-2"))).toEqual(repoBefore)
    db.transaction(tx => rebuildWorkspaceEdges(tx, "WS-1"))
    expect(db.read(tx => tx.edges.listBySource("WS-1", "document", "DOC-2"))).toEqual(repoBefore)
    db.close()
  })
})

describe("refreshDocumentEdges and clearDocumentEdges", () => {
  it("replaces one source's edges, reports how many were removed, and leaves other sources alone", () => {
    const db = open()
    db.transaction(tx => seedWorkspace(tx))
    db.transaction(tx => rebuildWorkspaceEdges(tx, "WS-1"))
    const issueBefore = db.read(tx => tx.edges.listBySource("WS-1", "issue", "ISS-1"))
    const doc2Before = db.read(tx => tx.edges.listBySource("WS-1", "document", "DOC-2"))

    const next: DocumentRecord = {
      ...(db.read(tx => tx.documents.get("DOC-1")) as DocumentRecord),
      blocks: [paragraph("p", [link("https://x.test/new#n", "新的")])],
    }
    const removed = db.transaction(tx => refreshDocumentEdges(tx, next))
    expect(removed).toBe(3)
    expect(db.read(tx => tx.edges.listBySource("WS-1", "document", "DOC-1"))).toEqual(edgesFromBlocks("WS-1", "document", "DOC-1", next.blocks as readonly Block[], "DOC-1"))
    expect(db.read(tx => tx.edges.listBySource("WS-1", "issue", "ISS-1"))).toEqual(issueBefore)
    expect(db.read(tx => tx.edges.listBySource("WS-1", "document", "DOC-2"))).toEqual(doc2Before)
    db.close()
  })

  it("skips a repository record in refreshDocumentEdges without clearing its existing edges", () => {
    const db = open()
    db.transaction(tx => {
      insertDoc(tx, "DOC-2", { source: "repo" })
      refreshDocumentMarkdownEdges(tx, "WS-1", "DOC-2", "[甲](https://x.test/keep)\n")
    })
    const repo = db.read(tx => tx.documents.get("DOC-2")) as DocumentRecord
    expect(db.transaction(tx => refreshDocumentEdges(tx, repo))).toBe(0)
    expect(db.read(tx => tx.edges.listBySource("WS-1", "document", "DOC-2"))).toHaveLength(1)
    db.close()
  })

  it("gives a soft-deleted record no edges and returns zero when there was nothing to remove", () => {
    const db = open()
    db.transaction(tx => seedWorkspace(tx))
    db.transaction(tx => rebuildWorkspaceEdges(tx, "WS-1"))
    const deleted: DocumentRecord = { ...(db.read(tx => tx.documents.get("DOC-1")) as DocumentRecord), deletedAt: 5_000 }
    expect(db.transaction(tx => refreshDocumentEdges(tx, deleted))).toBe(3)
    expect(db.read(tx => tx.edges.listBySource("WS-1", "document", "DOC-1"))).toEqual([])
    expect(db.transaction(tx => refreshDocumentEdges(tx, deleted))).toBe(0)
    db.close()
  })

  it("clears only the named document's edges, in its own workspace", () => {
    const db = open()
    db.transaction(tx => {
      seedWorkspace(tx, "WS-1")
      seedWorkspace(tx, "WS-2", "-b")
      rebuildWorkspaceEdges(tx, "WS-1")
      rebuildWorkspaceEdges(tx, "WS-2")
    })
    const removed = db.transaction(tx => clearDocumentEdges(tx, "WS-1", "DOC-2"))
    expect(removed).toBe(2)
    expect(db.read(tx => tx.edges.listBySource("WS-1", "document", "DOC-2"))).toEqual([])
    expect(db.read(tx => tx.edges.listBySource("WS-1", "document", "DOC-1"))).toHaveLength(3)
    expect(db.read(tx => tx.edges.listBySource("WS-2", "document", "DOC-2-b"))).toHaveLength(2)
    expect(db.read(tx => tx.edges.list("WS-2"))).toHaveLength(8)
    db.close()
  })
})

describe("refreshIssueEdges and clearIssueEdges", () => {
  it("replaces one work item's edges and leaves other sources alone", () => {
    const db = open()
    db.transaction(tx => seedWorkspace(tx))
    db.transaction(tx => rebuildWorkspaceEdges(tx, "WS-1"))
    const docBefore = db.read(tx => tx.edges.listBySource("WS-1", "document", "DOC-1"))
    const next: IssueRecord = {
      ...(db.read(tx => tx.issues.get("ISS-1")) as IssueRecord),
      blocks: [paragraph("p", [link("https://x.test/issue#frag", "工单里的")])],
    }
    const removed = db.transaction(tx => refreshIssueEdges(tx, next))
    expect(removed).toBe(3)
    expect(db.read(tx => tx.edges.listBySource("WS-1", "issue", "ISS-1"))).toEqual(edgesFromBlocks("WS-1", "issue", "ISS-1", next.blocks as readonly Block[]))
    expect(db.read(tx => tx.edges.listBySource("WS-1", "document", "DOC-1"))).toEqual(docBefore)
    db.close()
  })

  it("gives a trashed work item no edges and clears only that item", () => {
    const db = open()
    db.transaction(tx => {
      seedWorkspace(tx, "WS-1")
      seedWorkspace(tx, "WS-2", "-b")
      rebuildWorkspaceEdges(tx, "WS-1")
      rebuildWorkspaceEdges(tx, "WS-2")
    })
    const trashed: IssueRecord = { ...(db.read(tx => tx.issues.get("ISS-1")) as IssueRecord), deletedAt: 5_000 }
    expect(db.transaction(tx => refreshIssueEdges(tx, trashed))).toBe(3)
    expect(db.read(tx => tx.edges.listBySource("WS-1", "issue", "ISS-1"))).toEqual([])
    expect(db.read(tx => tx.edges.listBySource("WS-1", "document", "DOC-1"))).toHaveLength(3)
    expect(db.read(tx => tx.edges.list("WS-2"))).toHaveLength(8)

    expect(db.transaction(tx => clearIssueEdges(tx, "WS-2", "ISS-1-b"))).toBe(3)
    expect(db.read(tx => tx.edges.listBySource("WS-2", "issue", "ISS-1-b"))).toEqual([])
    expect(db.read(tx => tx.edges.listBySource("WS-1", "issue", "ISS-1"))).toEqual([])
    expect(db.read(tx => tx.edges.list("WS-2"))).toHaveLength(5)
    expect(db.read(tx => tx.edges.list("WS-1"))).toHaveLength(5)
    db.close()
  })
})

describe("entity_edge store and document_link coexistence", () => {
  it("exposes only reads, inserts and clears on the transaction port", () => {
    const db = open()
    db.read(tx => {
      expect(Object.keys(tx.edges).sort()).toEqual(["clearAll", "clearSource", "insert", "list", "listBySource", "listByTarget"])
    })
    db.close()
  })

  it("keeps document_link rows and derived edges independent of each other", () => {
    const db = open()
    db.transaction(tx => {
      seedWorkspace(tx)
      rebuildWorkspaceEdges(tx, "WS-1")
      tx.links.add({ issueId: "ISS-1", documentId: "DOC-2", role: "reference", createdBy: "mem-1", createdAt: 1_000 })
    })
    const linksBefore = db.read(tx => tx.links.list("ISS-1"))
    expect(linksBefore).toHaveLength(1)
    const edgesBefore = db.read(tx => tx.edges.list("WS-1"))

    // A link row (a relation an author declared) is not a content edge.
    expect(edgesBefore.some(edge => edge.targetId === "DOC-2" && edge.sourceId === "ISS-1")).toBe(false)

    // Rebuilding edges does not touch links.
    db.transaction(tx => rebuildWorkspaceEdges(tx, "WS-1"))
    expect(db.read(tx => tx.links.list("ISS-1"))).toEqual(linksBefore)

    // Adding and removing a link does not change edges.
    db.transaction(tx => {
      tx.links.add({ issueId: "ISS-1", documentId: "DOC-1", role: "deliverable", createdBy: "mem-1", createdAt: 1_000 })
      tx.links.remove("ISS-1", "DOC-2", "reference")
    })
    expect(db.read(tx => tx.edges.list("WS-1"))).toEqual(edgesBefore)
    expect(db.read(tx => tx.links.listByDocument("DOC-1")).map(row => row.issueId)).toEqual(["ISS-1"])
    db.close()
  })

  it("answers listByTarget from both managed and repository sources with the same rows as list", () => {
    const db = open()
    db.transaction(tx => seedWorkspace(tx))
    db.transaction(tx => rebuildWorkspaceEdges(tx, "WS-1"))
    const all = db.read(tx => tx.edges.list("WS-1"))
    const toDoc2 = db.read(tx => tx.edges.listByTarget("WS-1", "document", "DOC-2"))
    expect(toDoc2).toEqual(all.filter(edge => edge.targetKind === "document" && edge.targetId === "DOC-2"))
    expect(toDoc2.map(edge => edge.sourceId)).toEqual(["DOC-1"])
    const toDoc1 = db.read(tx => tx.edges.listByTarget("WS-1", "document", "DOC-1"))
    expect(toDoc1.map(edge => [edge.sourceId, edge.origin, edge.locator, edge.line])).toEqual([
      ["DOC-2", "link", "1", 1],
      ["ISS-1", "docRef", "dref", 0],
      ["ISS-1", "link", "p2", 0],
    ])
    expect(db.read(tx => tx.edges.listByTarget("WS-2", "document", "DOC-2"))).toEqual([])
    db.close()
  })
})

describe("derivation on stored rows", () => {
  it("gives a repository row no edges even with stale Markdown and derives a managed row's from its blocks", () => {
    const db = open()
    db.transaction(tx => {
      insertDoc(tx, "DOC-1", { blocks: seedSourceBlocks().docBlocks })
      insertDoc(tx, "DOC-3", { source: "repo", md: "[甲](matter://doc/DOC-1#h)\n[外](https://x.test/c/)\n" })
    })
    const managed = db.read(tx => tx.documents.get("DOC-1")) as DocumentRecord
    const repo = db.read(tx => tx.documents.get("DOC-3")) as DocumentRecord
    expect(documentEdges(repo)).toEqual([])
    expect(documentEdges(managed)).toEqual(edgesFromBlocks("WS-1", "document", "DOC-1", seedSourceBlocks().docBlocks, "DOC-1"))
    db.close()
  })
})
