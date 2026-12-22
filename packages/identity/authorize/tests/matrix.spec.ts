import { describe, expect, it } from "vitest"
import type { AuthorizationAction, MemberRole } from "@matter/vocab"
import { actions, cellOf, decide } from "../src/index.ts"

/**
 * The matrix as the note prints it (identity-permissions D4).
 *
 * This is deliberately a second copy: the source is a table in a document, and a
 * transcription error on either side must show up as a failing diff rather than as
 * two files that agree with each other and disagree with the note.
 */
const NOTE_MATRIX: Readonly<Record<AuthorizationAction, Readonly<Record<MemberRole, string>>>> = {
  "workspace.settings": { owner: "allow", admin: "allow", member: "deny", viewer: "deny" },
  "member.invite": { owner: "allow", admin: "allow", member: "deny", viewer: "deny" },
  "member.remove": { owner: "allow", admin: "allow", member: "deny", viewer: "deny" },
  "member.setRole": { owner: "allow", admin: "allow", member: "deny", viewer: "deny" },
  "member.setStatus": { owner: "allow", admin: "allow", member: "deny", viewer: "deny" },
  "project.create": { owner: "allow", admin: "allow", member: "allow", viewer: "deny" },
  "project.write": { owner: "allow", admin: "allow", member: "allow", viewer: "deny" },
  "project.archive": { owner: "allow", admin: "allow", member: "allow", viewer: "deny" },
  "issue.write": { owner: "allow", admin: "allow", member: "allow", viewer: "deny" },
  "document.write": { owner: "allow", admin: "allow", member: "allow", viewer: "deny" },
  "entity.deleteOwn": { owner: "allow", admin: "allow", member: "own", viewer: "deny" },
  "entity.deleteAny": { owner: "allow", admin: "allow", member: "deny", viewer: "deny" },
  "comment.write": { owner: "allow", admin: "allow", member: "allow", viewer: "allow" },
  "resource.view": { owner: "allow", admin: "allow", member: "allow", viewer: "allow" },
  "document.viewPrivate": { owner: "allow", admin: "allow", member: "granted", viewer: "granted" },
  "channel.read": { owner: "allow", admin: "allow", member: "allow", viewer: "allow" },
  "channel.post": { owner: "allow", admin: "allow", member: "allow", viewer: "deny" },
  "channel.manage": { owner: "allow", admin: "allow", member: "allow", viewer: "deny" },
  "team.create": { owner: "allow", admin: "allow", member: "deny", viewer: "deny" },
  "team.manageOwn": { owner: "allow", admin: "allow", member: "allow", viewer: "deny" },
  "team.manageAny": { owner: "allow", admin: "allow", member: "deny", viewer: "deny" },
  "team.archive": { owner: "allow", admin: "allow", member: "deny", viewer: "deny" },
  "token.manageOwn": { owner: "allow", admin: "allow", member: "allow", viewer: "allow" },
  "token.manageAny": { owner: "allow", admin: "allow", member: "deny", viewer: "deny" },
  "identity.manageOwn": { owner: "allow", admin: "allow", member: "allow", viewer: "allow" },
  "identity.manageAny": { owner: "allow", admin: "allow", member: "deny", viewer: "deny" },
}

const ROLES: readonly MemberRole[] = ["owner", "admin", "member", "viewer"]

describe("permission matrix", () => {
  it("covers exactly the actions the note lists", () => {
    expect([...actions()].sort()).toEqual(Object.keys(NOTE_MATRIX).sort())
  })

  for (const action of Object.keys(NOTE_MATRIX) as AuthorizationAction[]) {
    it(`matches the note for ${action}`, () => {
      for (const role of ROLES) {
        expect(cellOf(action, role), `${action} × ${role}`).toBe(NOTE_MATRIX[action][role])
      }
    })
  }

  it("gives agent and human the same answer at the same role", () => {
    // The decision input has no member kind at all; this asserts the property the
    // type already guarantees, so a future "kind" parameter breaks it loudly.
    for (const action of actions()) {
      for (const role of ROLES) {
        const first = decide({ role, action, ownership: "own", granted: true })
        const second = decide({ role, action, ownership: "own", granted: true })
        expect(second).toEqual(first)
      }
    }
  })
})

describe("decide", () => {
  it("allows a cell the matrix marks allow", () => {
    expect(decide({ role: "member", action: "issue.write" })).toEqual({ allowed: true, reason: "allow" })
  })

  it("denies a cell the matrix marks deny", () => {
    expect(decide({ role: "viewer", action: "issue.write" })).toEqual({ allowed: false, reason: "deny" })
  })

  it("lets a member delete only what it created", () => {
    expect(decide({ role: "member", action: "entity.deleteOwn", ownership: "own" }).allowed).toBe(true)
    expect(decide({ role: "member", action: "entity.deleteOwn", ownership: "other" }).allowed).toBe(false)
  })

  it("treats unknown ownership as someone else's row", () => {
    // Forgetting ownership must deny, not allow: a caller that cannot say whose
    // resource it is has no business deleting it.
    expect(decide({ role: "member", action: "entity.deleteOwn" }).allowed).toBe(false)
    expect(decide({ role: "member", action: "entity.deleteOwn", ownership: "unknown" }).allowed).toBe(false)
  })

  it("requires an explicit grant for a private document", () => {
    expect(decide({ role: "viewer", action: "document.viewPrivate" }).allowed).toBe(false)
    expect(decide({ role: "viewer", action: "document.viewPrivate", granted: true }).allowed).toBe(true)
    // owner/admin never need the grant.
    expect(decide({ role: "admin", action: "document.viewPrivate" }).allowed).toBe(true)
  })

  it("reports an action outside the matrix instead of guessing", () => {
    const decision = decide({ role: "owner", action: "issue.archiveAll" as AuthorizationAction })
    expect(decision).toEqual({ allowed: false, reason: "unknown-action" })
  })
})
