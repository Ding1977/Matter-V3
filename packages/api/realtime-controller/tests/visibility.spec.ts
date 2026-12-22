import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import type { MatterEvent } from "@matter/events"
import { openMatterDb } from "@matter/storage-sqlite"
import { eventVisible } from "../src/visibility.ts"

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function eventOf(kind: string, id: string): MatterEvent {
  return { seq: 1, type: `${kind}/created`, entity: { kind, id }, rev: 1, actorId: "USR-1", at: 1, patch: undefined }
}

describe("eventVisible", () => {
  it("filters private documents by role and explicit grants and revokes immediately", () => {
    const dir = mkdtempSync(join(tmpdir(), "matter-event-visible-"))
    dirs.push(dir)
    const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
    db.transaction((tx) => {
      tx.documents.insert({
        id: "DOC-1", workspaceId: "WS-1", kind: "doc", source: "matter", path: "/DOC-1",
        sortKey: "a", title: "Secret", createdBy: "USR-1", visibility: "private", createdAt: 1,
      })
      tx.documents.insert({
        id: "DOC-2", workspaceId: "WS-1", kind: "doc", source: "matter", path: "/DOC-2",
        sortKey: "b", title: "Public", createdBy: "USR-1", visibility: "inherit", createdAt: 1,
      })
    })
    const secretEvent = eventOf("document", "DOC-1")
    const publicEvent = eventOf("document", "DOC-2")
    const member = { userId: "USR-3", role: "member" as const }
    const owner = { userId: "USR-1", role: "owner" as const }

    expect(eventVisible(db, "WS-1", member, secretEvent)).toBe(false)
    expect(eventVisible(db, "WS-1", owner, secretEvent)).toBe(true)
    expect(eventVisible(db, "WS-1", member, publicEvent)).toBe(true)
    expect(eventVisible(db, "WS-1", { ...member, scopes: ["resource.view"] }, publicEvent)).toBe(true)

    db.transaction((tx) => {
      tx.resourceGrants.grant({
        workspaceId: "WS-1", resourceKind: "document", resourceId: "DOC-1",
        memberId: "USR-3", action: "document.viewPrivate", grantedBy: "USR-1", createdAt: 2,
      })
    })
    expect(eventVisible(db, "WS-1", member, secretEvent)).toBe(true)
    // A scoped token that lacks document.viewPrivate still does not receive the private event.
    expect(eventVisible(db, "WS-1", { ...member, scopes: ["resource.view"] }, secretEvent)).toBe(false)
    expect(eventVisible(db, "WS-1", { ...member, scopes: ["resource.view", "document.viewPrivate"] }, secretEvent)).toBe(true)

    db.transaction((tx) => {
      tx.resourceGrants.revoke("WS-1", "document", "DOC-1", "USR-3", "document.viewPrivate")
    })
    expect(eventVisible(db, "WS-1", member, secretEvent)).toBe(false)
    // Another workspace never receives the document event.
    expect(eventVisible(db, "WS-2", owner, secretEvent)).toBe(false)
    db.close()
  })
})
