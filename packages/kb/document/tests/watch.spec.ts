import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, MatterDb } from "@matter/storage"
import { createDocument } from "../src/index.ts"

const dirs: string[] = []
const actor: ActorContext = { kind: "owner", actorId: "USR-1", workspaceId: "WS-1" }

/**
 * Open a fresh database.
 * @returns the handle.
 */
function host(): MatterDb {
  const dir = mkdtempSync(join(tmpdir(), "matter-doc-watch-"))
  dirs.push(dir)
  return openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("document watches", () => {
  it("subscribes the author on creation", () => {
    const db = host()
    const doc = createDocument(db, actor, { requestId: "r1", kind: "doc", source: "matter", title: "文档" })
    const watchers = db.read((tx) => tx.watches.listWatchers("WS-1", "document", doc.id).map((row) => row.memberId))
    expect(watchers).toEqual(["USR-1"])
    db.close()
  })
})
