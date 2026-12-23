import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, MatterDb } from "@matter/storage"
import { createDocument } from "@matter/document"
import { rebuildWorkspaceEdges } from "@matter/references"
import { syncRepoDocs } from "../src/index.ts"

const dirs: string[] = []
const actor: ActorContext = { kind: "owner", actorId: "USR-1", workspaceId: "WS-1" }
const member: ActorContext = { kind: "member", actorId: "mem-1", workspaceId: "WS-1" }

function put(root: string, path: string, content: string): void {
  const full = join(root, path)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, content)
}

function host(): {
  readonly root: string
  readonly db: MatterDb
  readonly sync: (renames?: readonly { from: string; to: string }[]) => ReturnType<typeof syncRepoDocs>
} {
  const dir = mkdtempSync(join(tmpdir(), "matter-repo-docs-refs-"))
  dirs.push(dir)
  const root = join(dir, "repo")
  mkdirSync(root, { recursive: true })
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
  return {
    root,
    db,
    sync: (renames) => syncRepoDocs({
      db, workspaceId: "WS-1", repoId: "matter-v3", root, actor,
      ...(renames === undefined ? {} : { renames }),
    }),
  }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const edges = (db: MatterDb) => db.read(tx => tx.edges.list("WS-1"))
// Structural shapes of the block tree, kept local so this package's tests need no @matter/blocks link.
type TestInline = { type: "text"; text: string } | { type: "link"; href: string; children: TestInline[] }
type TestBlock = { id: string; rev: number; type: "paragraph"; inline: TestInline[] }
const text = (value: string): TestInline => ({ type: "text", text: value })
const link = (href: string, label: string): TestInline => ({ type: "link", href, children: [text(label)] })
const paragraph = (id: string, inline: readonly TestInline[]): TestBlock => ({ id, rev: 1, type: "paragraph", inline: [...inline] })

describe("repository documents and derived edges", () => {
  it("gives every synced file the edges its Markdown declares and keeps them in its own row", () => {
    const { root, db, sync } = host()
    const body = [
      "# 指南",
      "",
      "见 [规范](matter://doc/DOC-2#b-2)、[工单](matter://issue/ISS-7#comment%201) 和 [在线](https://EXAMPLE.com:443/guide/#Sec%20A)。",
      "",
      "<details><summary>[细节](matter://issue/ISS-8)</summary></details>",
      "",
      "| 列 | [表内](https://x.test/t/) |",
      "",
      "```",
      "[代码里](https://x.test/fenced)",
      "```",
      "",
      "行内 `[代码](https://x.test/inline)` 与 ![图](https://x.test/image.png)，[锚点](#标题)、[相对](./other.md#x) 都不是引用。",
      "",
    ].join("\n")
    put(root, "docs/guide.md", body)
    const report = sync()
    const id = report.ids["docs/guide.md"] as string
    expect(id).toBeDefined()
    const row = db.read(tx => tx.documents.get(id))
    expect(row?.source).toBe("repo")
    expect(row?.md).toBeUndefined()
    expect(row?.blocks).toBeUndefined()

    const found = edges(db)
    expect(found).toHaveLength(5)
    expect(found.every(edge => edge.sourceKind === "document" && edge.sourceId === id && edge.origin === "link")).toBe(true)
    expect(found.map(edge => [edge.line, edge.locator, edge.ordinal, edge.targetKind, edge.targetId, edge.anchor, edge.authorText])).toEqual([
      [3, "3", 0, "document", "DOC-2", "b-2", "规范"],
      [3, "3", 1, "issue", "ISS-7", "comment 1", "工单"],
      [3, "3", 2, "url", "https://example.com/guide", "Sec A", "在线"],
      [5, "5", 0, "issue", "ISS-8", "", "细节"],
      [7, "7", 0, "url", "https://x.test/t", "", "表内"],
    ])
    db.close()
  })

  it("stores only the content hash and derives edges from the candidate Markdown", () => {
    const { root, db, sync } = host()
    const body = "# 指南\r\n\r\n<details><summary>[细节](matter://issue/ISS-8)</summary></details>\r\n\r\n末尾没有换行"
    put(root, "docs/guide.md", body)
    const report = sync()
    const id = report.ids["docs/guide.md"] as string
    const row = db.read(tx => tx.documents.get(id))
    expect(row?.md).toBeUndefined()
    expect(row?.blocks).toBeUndefined()
    expect(row?.contentHash).toBe(createHash("sha256").update(body).digest("hex"))
    expect(edges(db).map(edge => [edge.sourceId, edge.targetKind, edge.targetId, edge.line])).toEqual([
      [id, "issue", "ISS-8", 3],
    ])
    db.close()
  })

  it("follows edits: old edges disappear and new ones appear under the same document id", () => {
    const { root, db, sync } = host()
    put(root, "docs/guide.md", "见 [旧目标](matter://doc/DOC-2) 。\n")
    const first = sync()
    const id = first.ids["docs/guide.md"] as string
    expect(edges(db).map(edge => [edge.sourceId, edge.targetKind, edge.targetId])).toEqual([[id, "document", "DOC-2"]])

    put(root, "docs/guide.md", "改为 [新目标](matter://issue/ISS-5#x) 。\n")
    const second = sync()
    expect(second).toMatchObject({ updated: 1, created: 0, moved: 0, removed: 0 })
    expect(second.ids["docs/guide.md"]).toBe(id)
    expect(edges(db).map(edge => [edge.sourceId, edge.targetKind, edge.targetId, edge.anchor, edge.line])).toEqual([
      [id, "issue", "ISS-5", "x", 1],
    ])
    db.close()
  })

  it("clears the edges of a file whose source disappeared and keeps the others", () => {
    const { root, db, sync } = host()
    put(root, "docs/keep.md", "见 [目标](matter://doc/DOC-9) 。\n")
    put(root, "docs/drop.md", "见 [别的](matter://issue/ISS-5) 。\n又见 [另一个](matter://doc/DOC-3) 。\n")
    const first = sync()
    const keepId = first.ids["docs/keep.md"] as string
    const dropId = first.ids["docs/drop.md"] as string
    expect(edges(db)).toHaveLength(3)
    expect(db.read(tx => tx.edges.listBySource("WS-1", "document", dropId))).toHaveLength(2)
    rmSync(join(root, "docs/drop.md"))
    const second = sync()
    expect(second).toMatchObject({ removed: 1, unchanged: 1 })
    expect(edges(db).map(edge => edge.sourceId)).toEqual([keepId])
    expect(db.read(tx => tx.edges.listBySource("WS-1", "document", dropId))).toEqual([])
    db.close()
  })

  it("follows a git rename: the moved document keeps its id and its edges", () => {
    const { root, db, sync } = host()
    put(root, "docs/old-name.md", "见 [目标](matter://doc/DOC-2#h) 。\n")
    const first = sync()
    const id = first.ids["docs/old-name.md"] as string
    const before = edges(db)
    expect(before).toHaveLength(1)
    renameSync(join(root, "docs/old-name.md"), join(root, "docs/new-name.md"))
    const second = sync([{ from: "docs/old-name.md", to: "docs/new-name.md" }])
    expect(second.moved).toBe(1)
    expect(second.ids["docs/new-name.md"]).toBe(id)
    expect(edges(db)).toEqual(before)
    db.close()
  })

  it("follows a lifecycle move: same id, same edges", () => {
    const { root, db, sync } = host()
    const from = ".agents/notes/proposed/architecture/2026-12-14-x.md"
    const to = ".agents/notes/implemented/architecture/2026-12-14-x.md"
    put(root, from, "见 [目标](matter://issue/ISS-7) 。\n")
    const first = sync()
    const id = first.ids[from] as string
    const before = edges(db)
    expect(before).toHaveLength(1)
    renameSync(join(root, from), (mkdirSync(join(root, ".agents/notes/implemented/architecture"), { recursive: true }), join(root, to)))
    const second = sync()
    expect(second.moved).toBe(1)
    expect(second.ids[to]).toBe(id)
    expect(edges(db)).toEqual(before)
    db.close()
  })

  it("follows a content-fingerprint move: same id, same edges", () => {
    const { root, db, sync } = host()
    put(root, "docs/guide.md", "见 [目标](https://x.test/a/) 。\n")
    const first = sync()
    const id = first.ids["docs/guide.md"] as string
    const before = edges(db)
    expect(before).toHaveLength(1)
    renameSync(join(root, "docs/guide.md"), (mkdirSync(join(root, "docs/user"), { recursive: true }), join(root, "docs/user/guide.md")))
    const second = sync()
    expect(second.moved).toBe(1)
    expect(second.ids["docs/user/guide.md"]).toBe(id)
    expect(edges(db)).toEqual(before)
    db.close()
  })

  it("adds edges for a newly created file and leaves existing rows alone", () => {
    const { root, db, sync } = host()
    put(root, "docs/a.md", "见 [目标](matter://doc/DOC-2) 。\n")
    const first = sync()
    const aId = first.ids["docs/a.md"] as string
    expect(edges(db)).toHaveLength(1)
    put(root, "docs/b.md", "见 [工单](matter://issue/ISS-3#c) 。\n")
    const second = sync()
    expect(second).toMatchObject({ created: 1, unchanged: 1 })
    const bId = second.ids["docs/b.md"] as string
    expect(edges(db).map(edge => [edge.sourceId, edge.targetId, edge.anchor])).toEqual([
      [aId, "DOC-2", ""],
      [bId, "ISS-3", "c"],
    ])
    db.close()
  })

  it("keeps edges of managed documents and work items correct across a sync", () => {
    const { root, db, sync } = host()
    const managed = createDocument(db, member, {
      requestId: "r1", kind: "doc", source: "matter", title: "托管规范",
      blocks: [paragraph("p", [link("matter://doc/DOC-2", "仓库文档"), link("https://x.test/m", "外部")])],
    })
    db.transaction(tx => {
      tx.issues.insert({
        id: "ISS-1", workspaceId: "WS-1", title: "工单", status: "todo", issueType: "task", sortKey: "a",
        createdBy: "mem-1", createdAt: 1_000,
        blocks: [paragraph("ip", [link("matter://doc/DOC-1#h", "托管规范")])],
      })
    })
    // The item is seeded through the storage port; the workspace rebuild gives it its edges.
    db.transaction(tx => rebuildWorkspaceEdges(tx, "WS-1"))
    const issue = { id: "ISS-1" }
    const managedBefore = db.read(tx => tx.edges.listBySource("WS-1", "document", managed.id))
    const issueBefore = db.read(tx => tx.edges.listBySource("WS-1", "issue", issue.id))
    expect(managedBefore).toHaveLength(2)
    expect(issueBefore).toHaveLength(1)

    put(root, "docs/a.md", "见 [托管规范](matter://doc/DOC-1) 。\n")
    const report = sync()
    const repoId = report.ids["docs/a.md"] as string
    expect(repoId).not.toBe(managed.id)

    expect(db.read(tx => tx.edges.listBySource("WS-1", "document", managed.id))).toEqual(managedBefore)
    expect(db.read(tx => tx.edges.listBySource("WS-1", "issue", issue.id))).toEqual(issueBefore)
    expect(edges(db).filter(edge => edge.sourceId === repoId).map(edge => edge.targetId)).toEqual([managed.id])
    expect(edges(db)).toHaveLength(4)

    // A second sync with nothing changed must not duplicate or drop anything.
    sync()
    expect(edges(db)).toHaveLength(4)
    expect(db.read(tx => tx.edges.listBySource("WS-1", "document", managed.id))).toEqual(managedBefore)
    expect(db.read(tx => tx.edges.listBySource("WS-1", "issue", issue.id))).toEqual(issueBefore)
    db.close()
  })

  it("does not write edges for another workspace when it rebuilds", () => {
    const { root, db, sync } = host()
    db.transaction(tx => {
      tx.documents.insert({
        id: "DOC-OTHER", workspaceId: "WS-2", kind: "doc", source: "matter", path: "/DOC-OTHER", sortKey: "a",
        title: "另一个空间", createdBy: "mem-2", visibility: "inherit", createdAt: 1_000,
        blocks: [paragraph("p", [link("https://x.test/other", "外部")])],
      })
    })
    put(root, "docs/a.md", "见 [目标](https://x.test/a) 。\n")
    sync()
    expect(edges(db).every(edge => edge.workspaceId === "WS-1")).toBe(true)
    expect(db.read(tx => tx.edges.list("WS-2"))).toEqual([])
    db.close()
  })

  it("fails the sync on a malformed candidate escape and leaves existing edges intact", () => {
    const { root, db, sync } = host()
    put(root, "docs/a.md", "见 [目标](https://x.test/a) 。\n")
    sync()
    const before = edges(db)
    expect(before).toHaveLength(1)
    put(root, "docs/bad.md", "见 [非法](matter://doc/%ZZ) 。\n")
    expect(() => sync()).toThrow(URIError)
    // The healthy file's edges stay as they were; the failed refresh rolled back.
    expect(edges(db)).toEqual(before)
    db.close()
  })
})
