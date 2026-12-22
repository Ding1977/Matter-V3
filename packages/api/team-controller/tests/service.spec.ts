import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { createIdentityService } from "@matter/identity"
import { openMatterDb } from "@matter/storage-sqlite"
import type { MatterDb } from "@matter/storage"
import type { MemberRole } from "@matter/vocab"
import { TeamControllerService, type TeamCaller } from "../src/service.ts"

const dirs: string[] = []
const NOW = Date.parse("2026-12-21T10:00:00+08:00")
const WS = "WS-1"

interface Host {
  readonly db: MatterDb
  readonly service: TeamControllerService
  readonly caller: (userId: string, role: MemberRole, scopes?: readonly string[]) => TeamCaller
}

/**
 * Seed owner, admin, two members and a viewer.
 * @returns the database, service and caller helper.
 */
function host(): Host {
  const dir = mkdtempSync(join(tmpdir(), "matter-team-controller-"))
  dirs.push(dir)
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: WS, now: () => NOW })
  const identity = createIdentityService(db, { now: () => NOW })
  identity.createOwner({
    requestId: "setup", email: "owner@example.com", name: "Owner", workspaceSlug: "w", workspaceName: "W", password: "s3cret-pass",
  })
  identity.addMember({ requestId: "admin", workspaceId: WS, email: "admin@example.com", name: "Admin", role: "admin" })
  identity.addMember({ requestId: "alice", workspaceId: WS, email: "alice@example.com", name: "Alice", role: "member" })
  identity.addMember({ requestId: "bob", workspaceId: WS, email: "bob@example.com", name: "Bob", role: "member" })
  identity.addMember({ requestId: "viewer", workspaceId: WS, email: "viewer@example.com", name: "Viewer", role: "viewer" })
  return {
    db,
    service: new TeamControllerService(db, () => NOW),
    caller: (userId, role, scopes) => ({
      actor: { kind: "member", actorId: userId, workspaceId: WS },
      role,
      ...(scopes === undefined ? {} : { scopes }),
    }),
  }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("TeamControllerService", () => {
  it("creates teams as owner/admin and rejects member creation", () => {
    const { db, service, caller } = host()
    const admin = caller("USR-2", "admin")
    const created = service.create(admin, { requestId: "t1", name: "Platform", members: [{ memberId: "USR-3", role: "lead" }] })
    expect(created).toMatchObject({ id: "TEAM-1", name: "Platform", slug: "platform", visibility: "workspace" })
    expect(created.members.map(member => member.memberId).sort()).toEqual(["USR-2", "USR-3"])
    expect(() => service.create(caller("USR-3", "member"), { requestId: "t2", name: "No" })).toThrow(/may not team.create/)
    expect(() => service.create(caller("USR-2", "admin", ["resource.view"]), { requestId: "t3", name: "Scoped" }))
      .toThrow(/token scope may not team.create/)
    expect(service.list(admin).map(team => team.id)).toEqual(["TEAM-1"])
    expect(db.read(tx => tx.activity.list("team", "TEAM-1")).map(row => row.event)).toContain("team/created")
    db.close()
  })

  it("enforces visibility and the team lead rule for updates and rosters", () => {
    const { db, service, caller } = host()
    const admin = caller("USR-2", "admin")
    const alice = caller("USR-3", "member")
    const bob = caller("USR-4", "member")
    const viewer = caller("USR-5", "viewer")
    service.create(admin, { requestId: "open", name: "Open" })
    service.create(admin, {
      requestId: "closed",
      name: "Closed",
      visibility: "private",
      members: [{ memberId: "USR-3", role: "lead" }],
    })
    expect(service.list(alice).map(team => team.id)).toEqual(["TEAM-1", "TEAM-2"])
    expect(service.list(bob).map(team => team.id)).toEqual(["TEAM-1"])
    expect(service.list(viewer).map(team => team.id)).toEqual(["TEAM-1"])
    expect(service.list(caller("USR-1", "owner")).map(team => team.id)).toEqual(["TEAM-1", "TEAM-2"])
    expect(() => service.get(bob, "TEAM-2")).toThrow(/no team/)
    expect(service.get(alice, "TEAM-2").id).toBe("TEAM-2")

    const updated = service.update(alice, {
      teamId: "TEAM-2",
      patch: { name: "Closed Core", visibility: "private" },
    })
    expect(updated.name).toBe("Closed Core")
    expect(service.setMembers(alice, {
      teamId: "TEAM-2",
      members: [{ memberId: "USR-3", role: "lead" }, { memberId: "USR-4", role: "member" }],
    }).members.map(member => member.memberId).sort()).toEqual(["USR-3", "USR-4"])
    expect(service.get(bob, "TEAM-2").id).toBe("TEAM-2")
    expect(() => service.update(bob, { teamId: "TEAM-2", patch: { name: "No" } }))
      .toThrow(/only a team lead/)
    expect(() => service.update(caller("USR-5", "viewer"), { teamId: "TEAM-1", patch: { name: "No" } }))
      .toThrow(/may not team.manageOwn/)
    expect(service.update(admin, { teamId: "TEAM-2", patch: { name: "Admin edit" } }).name).toBe("Admin edit")
    db.close()
  })

  it("archives and restores teams for owner/admin only", () => {
    const { db, service, caller } = host()
    const admin = caller("USR-2", "admin")
    const alice = caller("USR-3", "member")
    service.create(admin, { requestId: "t1", name: "Platform", members: [{ memberId: "USR-3", role: "lead" }] })
    expect(() => service.archive(alice, "TEAM-1")).toThrow(/may not team.archive/)
    const archived = service.archive(admin, "TEAM-1")
    expect(archived.archivedAt).toBe(NOW)
    expect(service.list(admin).map(team => team.id)).toEqual([])
    expect(service.list(admin, { includeArchived: true }).map(team => team.id)).toEqual(["TEAM-1"])
    expect(() => service.update(admin, { teamId: "TEAM-1", patch: { name: "No" } })).toThrow(/archived/)
    expect(service.unarchive(admin, "TEAM-1").archivedAt).toBeUndefined()
    expect(service.list(admin).map(team => team.id)).toEqual(["TEAM-1"])
    db.close()
  })
})
