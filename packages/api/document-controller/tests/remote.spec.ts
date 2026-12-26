import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Context } from "@deepseek-ai/cordis"
import type { RemoteError } from "@deepseek-ai/dsh-typert-protocol"
import { afterEach, describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, MatterDb } from "@matter/storage"
import { DocumentRemoteService, DocumentService } from "../src/index.ts"

const dirs: string[] = []
const actor: ActorContext = { kind: "owner", actorId: "owner", workspaceId: "ws-1" }

function host(): { readonly ctx: Context; readonly db: MatterDb; readonly remote: DocumentRemoteService } {
  const dir = mkdtempSync(join(tmpdir(), "matter-document-remote-"))
  dirs.push(dir)
  const ctx = new Context()
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: actor.workspaceId })
  return { ctx, db, remote: new DocumentRemoteService(ctx, new DocumentService(db), () => actor) }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("DocumentRemoteService error mapping", () => {
  it("publishes the namespace and renders a tree over the wire", async () => {
    const { ctx, db, remote } = host()
    expect(ctx.reflect.get("matterDocuments")).toBeInstanceOf(DocumentRemoteService)

    const folder = await remote.create({ requestId: "r1", kind: "folder", source: "matter", title: "规范" })
    await remote.create({
      requestId: "r2", kind: "doc", source: "matter", title: "架构", parentId: folder.id, md: "# 架构",
    })
    const tree = await remote.tree()
    expect(tree).toHaveLength(2)
    expect(tree.every(node => node.children.length === 0)).toBe(true)
    expect(tree.map(node => node.document.path)).toEqual([`/${folder.id}`, "/DOC-2"])
    expect(JSON.stringify(tree)).not.toContain("blocks")
    db.close()
  })

  it("maps a stale revision to document/conflict", async () => {
    const { db, remote } = host()
    const created = await remote.create({ requestId: "r1", kind: "doc", source: "matter", title: "旧" })
    await remote.update({ documentId: created.id, baseRev: 1, patch: { title: "新" } })

    const error = await remote.update({ documentId: created.id, baseRev: 1, patch: { title: "过期" } })
      .then(() => undefined, (thrown: RemoteError<"document/conflict">) => thrown)
    expect(error?.code).toBe("document/conflict")
    db.close()
  })

  it("maps a missing row to document/not-found and a non-null parent move to document/tree-removed", async () => {
    const { db, remote } = host()
    const missing = await remote.get("DOC-404")
      .then(() => undefined, (thrown: RemoteError<"document/not-found">) => thrown)
    expect(missing?.code).toBe("document/not-found")

    const outer = await remote.create({ requestId: "r1", kind: "folder", source: "matter", title: "o" })
    const inner = await remote.create({
      requestId: "r2", kind: "folder", source: "matter", title: "i", parentId: outer.id,
    })
    const error = await remote.move({ documentId: outer.id, baseRev: outer.rev, parentId: inner.id })
      .then(() => undefined, (thrown: RemoteError<"document/tree-removed">) => thrown)
    expect(error?.code).toBe("document/tree-removed")
    db.close()
  })
})
