import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { createIdentityService } from "@matter/identity"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, MatterDb } from "@matter/storage"
import {
  archiveTeam,
  createTeam,
  entityTeamVisible,
  getTeam,
  getVisibleTeam,
  listTeams,
  listVisibleTeams,
  setTeamMembers,
  teamAssignable,
  teamRoleOf,
  teamScopeVisible,
  teamVisible,
  unarchiveTeam,
  updateTeam,
  type TeamAccessContext,
} from "../src/index.ts"

const dirs: string[] = []
const NOW = Date.parse("2026-12-21T10:00:00+08:00")
const WS = "WS-1"
const ACTOR: ActorContext = { kind: "member", actorId: "USR-1", workspaceId: WS }

interface Host {
  readonly db: MatterDb
  readonly ctx: (userId: string, role: TeamAccessContext["role"]) => TeamAccessContext
}

/**
 * Seed an owner and two member accounts in one workspace.
 * @returns the database and access-context helper.
 */
function host(): Host {
  const dir = mkdtempSync(join(tmpdir(), "matter-team-"))
  dirs.push(dir)
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: WS, now: () => NOW })
  const identity = createIdentityService(db, { now: () => NOW })
  identity.createOwner({
    requestId: "setup", email: "owner@example.com", name: "Owner", workspaceSlug: "w", workspaceName: "W", password: "s3cret-pass",
  })
  identity.addMember({ requestId: "alice", workspaceId: WS, email: "alice@example.com", name: "Alice", role: "member" })
  identity.addMember({ requestId: "bob", workspaceId: WS, email: "bob@example.com", name: "Bob", role: "member" })
  return { db, ctx: (userId, role) => ({ workspaceId: WS, userId, role }) }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("team domain", () => {
  it("creates a team with the creator as lead and replays by request id", () => {
    const { db } = host()
    const first = createTeam(db, ACTOR, {
      requestId: "t1",
      name: "Platform",
      members: [{ memberId: "USR-2", role: "member" }],
    }, { now: () => NOW })
    expect(first.team).toMatchObject({ id: "TEAM-1", name: "Platform", slug: "platform", visibility: "workspace", createdBy: "USR-1" })
    expect(first.members.map(member => [member.memberId, member.role])).toEqual([
      ["USR-1", "lead"],
      ["USR-2", "member"],
    ])
    const replay = createTeam(db, ACTOR, {
      requestId: "t1",
      name: "Platform",
    }, { now: () => NOW + 10 })
    expect(replay.team.id).toBe("TEAM-1")
    expect(db.read(tx => tx.activity.list("team", "TEAM-1"))).toHaveLength(1)
    expect(db.read(tx => tx.outbox.head())).toBe(1)
    expect(() => createTeam(db, ACTOR, { requestId: "t2", name: "Other", slug: "platform" })).toThrow(/slug already exists/)
    const derived = createTeam(db, ACTOR, { requestId: "t2b", name: "Platform" })
    expect(derived.team.slug).toBe("platform-team-2")
    expect(() => createTeam(db, ACTOR, { requestId: "t3", name: "Bad", members: [{ memberId: "USR-9", role: "member" }] }))
      .toThrow(/does not belong/)
    expect(() => createTeam(db, ACTOR, { requestId: "t4", name: "Bad", members: [{ memberId: "USR-2", role: "owner" }] }))
      .toThrow(/unknown team role/)
    expect(() => createTeam(db, ACTOR, { requestId: "t5", name: "" })).toThrow(/team name/)
    db.close()
  })

  it("enforces at least one lead and validates replacement rosters", () => {
    const { db } = host()
    createTeam(db, ACTOR, { requestId: "t1", name: "Platform", members: [{ memberId: "USR-2", role: "lead" }] })
    expect(() => setTeamMembers(db, ACTOR, {
      teamId: "TEAM-1",
      members: [{ memberId: "USR-2", role: "member" }],
    })).toThrow(/at least one lead/)
    const updated = setTeamMembers(db, ACTOR, {
      teamId: "TEAM-1",
      members: [
        { memberId: "USR-1", role: "member" },
        { memberId: "USR-2", role: "lead" },
        { memberId: "USR-3", role: "member" },
      ],
    }, { now: () => NOW + 5 })
    expect(updated.members.map(member => member.memberId).sort()).toEqual(["USR-1", "USR-2", "USR-3"])
    expect(teamRoleOf(db, "TEAM-1", "USR-2")).toBe("lead")
    expect(teamRoleOf(db, "TEAM-1", "USR-3")).toBe("member")
    db.close()
  })

  it("filters teams and resource scope by visibility, roster and workspace role", () => {
    const { db, ctx } = host()
    const open = createTeam(db, ACTOR, { requestId: "open", name: "Open", visibility: "workspace" })
    const closed = createTeam(db, ACTOR, {
      requestId: "closed",
      name: "Closed",
      visibility: "private",
      members: [{ memberId: "USR-3", role: "member" }],
    })
    expect(listVisibleTeams(db, ctx("USR-2", "member")).map(row => row.team.id)).toEqual([open.team.id])
    expect(listVisibleTeams(db, ctx("USR-3", "member")).map(row => row.team.id)).toEqual([open.team.id, closed.team.id])
    expect(listVisibleTeams(db, ctx("USR-2", "viewer")).map(row => row.team.id)).toEqual([open.team.id])
    expect(listVisibleTeams(db, ctx("USR-1", "owner")).map(row => row.team.id)).toEqual([open.team.id, closed.team.id])
    expect(getVisibleTeam(db, ctx("USR-2", "member"), closed.team.id)).toBeUndefined()
    expect(getVisibleTeam(db, ctx("USR-3", "member"), closed.team.id)?.team.id).toBe(closed.team.id)
    expect(getVisibleTeam(db, ctx("USR-1", "owner"), closed.team.id)?.team.id).toBe(closed.team.id)
    expect(teamScopeVisible(db, ctx("USR-2", "member"), undefined)).toBe(true)
    expect(teamScopeVisible(db, ctx("USR-2", "member"), closed.team.id)).toBe(false)
    expect(teamScopeVisible(db, ctx("USR-3", "member"), closed.team.id)).toBe(true)
    expect(teamVisible(open.team, undefined, "member")).toBe(true)
    expect(teamVisible(closed.team, "member", "viewer")).toBe(true)
    expect(teamVisible(closed.team, undefined, "member")).toBe(false)
    expect(listTeams(db, WS).map(row => row.team.id)).toEqual(["TEAM-1", "TEAM-2"])
    db.close()
  })

  it("filters entity events by team scope", () => {
    const { db, ctx } = host()
    const closed = createTeam(db, ACTOR, {
      requestId: "closed",
      name: "Closed",
      visibility: "private",
      members: [{ memberId: "USR-3", role: "member" }],
    })
    const project = db.transaction((tx) => {
      tx.projects.insert({
        id: "PRJ-1", workspaceId: WS, key: "P1", title: "Private project", status: "planned",
        teamId: closed.team.id, createdAt: NOW,
      })
      tx.outbox.append({ type: "project/created", entityKind: "project", entityId: "PRJ-1", actorId: "USR-1", at: NOW })
      return tx.projects.get("PRJ-1")
    })
    expect(project?.teamId).toBe("TEAM-1")
    expect(entityTeamVisible(db, ctx("USR-2", "member"), "project", "PRJ-1")).toBe(false)
    expect(entityTeamVisible(db, ctx("USR-3", "member"), "project", "PRJ-1")).toBe(true)
    expect(entityTeamVisible(db, ctx("USR-1", "owner"), "project", "PRJ-1")).toBe(true)
    expect(entityTeamVisible(db, ctx("USR-2", "member"), "issue", "ISS-404")).toBe(true)
    expect(entityTeamVisible(db, ctx("USR-2", "member"), "team", closed.team.id)).toBe(false)
    expect(entityTeamVisible(db, ctx("USR-3", "member"), "team", closed.team.id)).toBe(true)
    db.close()
  })

  it("updates metadata, archives and unarchives with activity and assignability checks", () => {
    const { db } = host()
    createTeam(db, ACTOR, { requestId: "t1", name: "Platform", visibility: "workspace" })
    const updated = updateTeam(db, ACTOR, {
      teamId: "TEAM-1",
      patch: { name: "Core Platform", slug: "core-platform", visibility: "private" },
    }, { now: () => NOW + 1 })
    expect(updated.team).toMatchObject({ name: "Core Platform", slug: "core-platform", visibility: "private" })
    expect(db.read(tx => teamAssignable(tx, WS, "TEAM-1"))).toBe(true)
    expect(db.read(tx => teamAssignable(tx, WS, "TEAM-404"))).toBe(false)
    expect(db.read(tx => teamAssignable(tx, WS, undefined))).toBe(true)

    const archived = archiveTeam(db, ACTOR, { teamId: "TEAM-1" }, { now: () => NOW + 2 })
    expect(archived.team.archivedAt).toBe(NOW + 2)
    expect(getTeam(db, WS, "TEAM-1").team.archivedAt).toBe(NOW + 2)
    expect(() => updateTeam(db, ACTOR, { teamId: "TEAM-1", patch: { name: "No" } })).toThrow(/archived/)
    expect(() => archiveTeam(db, ACTOR, { teamId: "TEAM-1" })).toThrow(/already archived/)
    expect(db.read(tx => teamAssignable(tx, WS, "TEAM-1"))).toBe(false)
    const restored = unarchiveTeam(db, ACTOR, { teamId: "TEAM-1" }, { now: () => NOW + 3 })
    expect(restored.team.archivedAt).toBeUndefined()
    expect(db.read(tx => tx.activity.list("team", "TEAM-1")).map(row => row.event)).toEqual([
      "team/created", "team/changed", "team/archived", "team/unarchived",
    ])
    db.close()
  })
})
