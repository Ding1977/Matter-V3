import { describe, expect, it } from "vitest"
import type { MemberDto, WhoAmIDto } from "@matter/identity-controller/types"
import type { TeamDto } from "@matter/team-controller/types"
import { createTranslator } from "../src/client/locale.ts"
import {
  memberLabel,
  memberOptionLabel,
  rosterDraftOf,
  teamAccess,
  teamEditable,
  teamErrorMessage,
  teamLeads,
  teamMemberCount,
  validateRoster,
} from "../src/client/teams-domain.ts"

const t = createTranslator()

/** One workspace member row. */
function member(userId: string, role: string, extra: Partial<MemberDto> = {}): MemberDto {
  return {
    workspaceId: "WS-1",
    userId,
    email: `${userId.toLowerCase()}@example.com`,
    name: userId,
    role,
    kind: "human",
    status: "active",
    ...extra,
  }
}

/** One team with optional roster. */
function team(members: TeamDto["members"], extra: Partial<TeamDto> = {}): TeamDto {
  return {
    id: "TEAM-1",
    workspaceId: "WS-1",
    name: "平台组",
    slug: "platform",
    visibility: "workspace",
    createdBy: "USR-1",
    createdAt: 1,
    updatedAt: 1,
    members,
    ...extra,
  }
}

const ROSTER: TeamDto["members"] = [
  { memberId: "USR-3", role: "lead", addedBy: "USR-1", addedAt: 1 },
  { memberId: "USR-4", role: "member", addedBy: "USR-1", addedAt: 1 },
]

describe("teamAccess", () => {
  it("lets owner/admin create, archive and manage without a roster role", () => {
    for (const role of ["owner", "admin"]) {
      const me: WhoAmIDto = { ...member("USR-1", role), scopes: [] }
      const access = teamAccess(me, team(ROSTER))
      expect(access).toEqual({ canCreate: true, canArchive: true, isLead: false, canManage: true })
    }
  })

  it("lets a workspace member who is team lead manage only their own team", () => {
    const lead = teamAccess(member("USR-3", "member"), team(ROSTER))
    expect(lead).toEqual({ canCreate: false, canArchive: false, isLead: true, canManage: true })
    const plain = teamAccess(member("USR-4", "member"), team(ROSTER))
    expect(plain).toEqual({ canCreate: false, canArchive: false, isLead: false, canManage: false })
    const otherTeam = teamAccess(member("USR-3", "member"), team([{ memberId: "USR-4", role: "lead", addedBy: "USR-1", addedAt: 1 }]))
    expect(otherTeam.canManage).toBe(false)
  })

  it("keeps viewer upper bound even when the viewer is listed as lead", () => {
    const access = teamAccess(member("USR-3", "viewer"), team(ROSTER))
    expect(access.isLead).toBe(true)
    expect(access.canManage).toBe(false)
    expect(access.canCreate).toBe(false)
    expect(access.canArchive).toBe(false)
  })

  it("narrows operations with token scopes and disables everything without a caller", () => {
    const scoped: WhoAmIDto = { ...member("USR-1", "owner"), scopes: ["resource.view"] }
    expect(teamAccess(scoped, team(ROSTER))).toEqual({
      canCreate: false, canArchive: false, isLead: false, canManage: false,
    })
    const leadScoped: WhoAmIDto = { ...member("USR-3", "member"), scopes: ["team.manageOwn"] }
    expect(teamAccess(leadScoped, team(ROSTER)).canManage).toBe(true)
    expect(teamAccess(undefined, team(ROSTER))).toEqual({
      canCreate: false, canArchive: false, isLead: false, canManage: false,
    })
  })

  it("disables editing archived teams while keeping archive permission detection", () => {
    const archived = team(ROSTER, { archivedAt: 5 })
    expect(teamEditable(archived, member("USR-1", "owner"))).toBe(false)
    expect(teamEditable(team(ROSTER), member("USR-1", "owner"))).toBe(true)
  })
})

describe("team roster helpers", () => {
  it("reads leads and member count from the roster", () => {
    const value = team(ROSTER)
    expect(teamLeads(value).map(entry => entry.memberId)).toEqual(["USR-3"])
    expect(teamMemberCount(value)).toBe(2)
    expect(rosterDraftOf(value)).toEqual([
      { memberId: "USR-3", role: "lead" },
      { memberId: "USR-4", role: "member" },
    ])
  })

  it("validates a replacement roster before saving", () => {
    expect(validateRoster([{ memberId: "USR-3", role: "lead" }, { memberId: "USR-4", role: "member" }])).toBeNull()
    expect(validateRoster([])).toBe("teamRosterNeedLead")
    expect(validateRoster([{ memberId: "USR-3", role: "member" }])).toBe("teamRosterNeedLead")
    expect(validateRoster([
      { memberId: "USR-3", role: "lead" },
      { memberId: "USR-3", role: "member" },
    ])).toBe("teamRosterDuplicate")
    expect(validateRoster([{ memberId: "USR-3", role: "owner" }])).toBe("teamRosterInvalid")
    expect(validateRoster([{ memberId: "USR-3", role: "member" }], false)).toBeNull()
  })

  it("resolves labels with email, agent suffix and id fallbacks", () => {
    const members: MemberDto[] = [
      member("USR-1", "owner", { name: "Owner" }),
      member("USR-2", "member", { name: "", email: "bot@example.com", kind: "agent" }),
      member("USR-3", "member", { name: "", email: "" }),
    ]
    expect(memberLabel(members, "USR-1")).toBe("Owner")
    expect(memberLabel(members, "USR-2")).toBe("bot@example.com")
    expect(memberLabel(members, "USR-3")).toBe("USR-3")
    expect(memberLabel(members, "USR-404")).toBe("USR-404")
    expect(memberOptionLabel(members[1]!, t)).toBe("bot@example.com · Agent")
    expect(memberOptionLabel(members[0]!, t)).toBe("Owner")
  })

  it("maps team error codes to localized copy and falls back to messages", () => {
    const errorWith = (code: string, message = "internal"): Error =>
      Object.assign(new Error(message), { code })
    expect(teamErrorMessage(errorWith("team/forbidden"), t)).toBe(t("teamErrorForbidden"))
    expect(teamErrorMessage(errorWith("team/not-found"), t)).toBe(t("teamErrorNotFound"))
    expect(teamErrorMessage(errorWith("team/conflict"), t)).toBe(t("teamErrorConflict"))
    expect(teamErrorMessage(errorWith("team/invalid-request"), t)).toBe(t("teamErrorInvalid"))
    expect(teamErrorMessage(new Error("boom"), t)).toBe("boom")
  })
})
