import { describe, expect, it } from "vitest"
import { createPresenceStore, PRESENCE_TTL_MS } from "../src/index.ts"

const T0 = 10_000

describe("presence", () => {
  it("lists viewers of one entity", () => {
    const presence = createPresenceStore()
    presence.enter({ workspaceId: "WS-1", memberId: "USR-1", entityKind: "issue", entityId: "ISS-1", at: T0 })
    presence.enter({ workspaceId: "WS-1", memberId: "USR-2", entityKind: "issue", entityId: "ISS-1", at: T0 })
    presence.enter({ workspaceId: "WS-1", memberId: "USR-3", entityKind: "issue", entityId: "ISS-2", at: T0 })
    expect(presence.viewers({ entityKind: "issue", entityId: "ISS-1", now: T0 }).map((entry) => entry.memberId).sort())
      .toEqual(["USR-1", "USR-2"])
  })

  it("replaces a member's position instead of stacking entries", () => {
    const presence = createPresenceStore()
    presence.enter({ workspaceId: "WS-1", memberId: "USR-1", entityKind: "issue", entityId: "ISS-1", at: T0 })
    presence.enter({ workspaceId: "WS-1", memberId: "USR-1", entityKind: "issue", entityId: "ISS-2", at: T0 })
    expect(presence.size()).toBe(1)
    expect(presence.viewers({ entityKind: "issue", entityId: "ISS-1", now: T0 })).toHaveLength(0)
    expect(presence.viewers({ entityKind: "issue", entityId: "ISS-2", now: T0 })).toHaveLength(1)
  })

  it("reports who else is editing a block", () => {
    const presence = createPresenceStore()
    presence.enter({ workspaceId: "WS-1", memberId: "USR-1", entityKind: "document", entityId: "DOC-1", blockId: "b1", at: T0 })
    expect(presence.blockLock({ entityKind: "document", entityId: "DOC-1", blockId: "b1", now: T0 })?.memberId).toBe("USR-1")
    // The editor asking about their own block sees nobody else.
    expect(presence.blockLock({
      entityKind: "document", entityId: "DOC-1", blockId: "b1", now: T0, exceptMemberId: "USR-1",
    })).toBeUndefined()
    // A second person gets the first editor.
    expect(presence.blockLock({
      entityKind: "document", entityId: "DOC-1", blockId: "b1", now: T0, exceptMemberId: "USR-2",
    })?.memberId).toBe("USR-1")
  })

  it("releases a block when the editor moves to another block", () => {
    const presence = createPresenceStore()
    presence.enter({ workspaceId: "WS-1", memberId: "USR-1", entityKind: "document", entityId: "DOC-1", blockId: "b1", at: T0 })
    presence.enter({ workspaceId: "WS-1", memberId: "USR-1", entityKind: "document", entityId: "DOC-1", blockId: "b2", at: T0 })
    expect(presence.blockLock({ entityKind: "document", entityId: "DOC-1", blockId: "b1", now: T0 })).toBeUndefined()
    expect(presence.blockLock({ entityKind: "document", entityId: "DOC-1", blockId: "b2", now: T0 })?.memberId).toBe("USR-1")
  })

  it("hides entries older than the TTL without waiting for a sweep", () => {
    const presence = createPresenceStore()
    presence.enter({ workspaceId: "WS-1", memberId: "USR-1", entityKind: "issue", entityId: "ISS-1", at: T0 })
    expect(presence.viewers({ entityKind: "issue", entityId: "ISS-1", now: T0 + PRESENCE_TTL_MS })).toHaveLength(1)
    expect(presence.viewers({ entityKind: "issue", entityId: "ISS-1", now: T0 + PRESENCE_TTL_MS + 1 })).toHaveLength(0)
  })

  it("keeps an entry alive with heartbeats", () => {
    const presence = createPresenceStore()
    presence.enter({ workspaceId: "WS-1", memberId: "USR-1", entityKind: "issue", entityId: "ISS-1", at: T0 })
    expect(presence.heartbeat({ workspaceId: "WS-1", memberId: "USR-1", at: T0 + 30_000 })).toBe(true)
    expect(presence.viewers({ entityKind: "issue", entityId: "ISS-1", now: T0 + 80_000 })).toHaveLength(1)
  })

  it("refuses a heartbeat for an unknown member", () => {
    const presence = createPresenceStore()
    expect(presence.heartbeat({ workspaceId: "WS-1", memberId: "USR-9", at: T0 })).toBe(false)
  })

  it("removes expired entries on sweep and leaves fresh ones", () => {
    const presence = createPresenceStore()
    presence.enter({ workspaceId: "WS-1", memberId: "USR-1", entityKind: "issue", entityId: "ISS-1", at: T0 })
    presence.enter({ workspaceId: "WS-1", memberId: "USR-2", entityKind: "issue", entityId: "ISS-1", at: T0 + 50_000 })
    expect(presence.sweep(T0 + PRESENCE_TTL_MS + 1)).toBe(1)
    expect(presence.size()).toBe(1)
    expect(presence.viewers({ entityKind: "issue", entityId: "ISS-1", now: T0 + PRESENCE_TTL_MS + 1 })[0]?.memberId).toBe("USR-2")
  })

  it("returns leave's outcome and keeps other workspaces separate", () => {
    const presence = createPresenceStore()
    presence.enter({ workspaceId: "WS-1", memberId: "USR-1", entityKind: "issue", entityId: "ISS-1", at: T0 })
    presence.enter({ workspaceId: "WS-2", memberId: "USR-1", entityKind: "issue", entityId: "ISS-1", at: T0 })
    expect(presence.leave({ workspaceId: "WS-1", memberId: "USR-1" })).toBe(true)
    expect(presence.leave({ workspaceId: "WS-1", memberId: "USR-1" })).toBe(false)
    expect(presence.size()).toBe(1)
  })
})
