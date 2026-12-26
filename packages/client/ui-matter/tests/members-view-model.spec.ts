import { describe, expect, it } from "vitest"
import type { MemberChannelDto, MemberDto, WhoAmIDto } from "@matter/identity-controller/types"
import { createTranslator } from "../src/client/locale.ts"
import {
  accessRoleKey,
  canChangeMemberRole,
  canRemoveMember,
  channelBadgeRoleKey,
  channelsOf,
  directoryCounts,
  formatRelativeTime,
  maskEmail,
  matchesBotQuery,
  matchesMemberQuery,
  memberCategory,
  normalizeQuery,
  roleHintKey,
  scopeAllows,
  showFullMemberEmail,
  sortBots,
  sortMembers,
  visibleEmail,
  workerOnlineOf,
  workspacePermissions,
} from "../src/client/views/members/members-view-model.ts"
import { makeMember } from "./members-fixture.ts"

const t = createTranslator()

function caller(overrides: Partial<WhoAmIDto> = {}): WhoAmIDto {
  return {
    workspaceId: "WS-1",
    userId: "USR-1",
    email: "owner@example.com",
    name: "Owner",
    role: "owner",
    kind: "human",
    status: "active",
    ...overrides,
  }
}

const agents: readonly MemberChannelDto[] = [
  { memberId: "A-online", channelId: "C1", channelName: "Build", role: "worker", workerRegistered: true, workerOnline: true, workerRuntime: "codex" },
  { memberId: "A-offline", channelId: "C1", channelName: "Build", role: "worker", workerRegistered: true, workerOnline: false },
]

describe("members view model", () => {
  it("maps member kinds to human/agent categories and counts pre-search", () => {
    expect(memberCategory({ kind: "human" })).toBe("human")
    expect(memberCategory({ kind: "agent" })).toBe("agent")
    expect(memberCategory({ kind: "something-else" })).toBe("human")
    const members = [
      makeMember({ userId: "U1", name: "A", kind: "human" }),
      makeMember({ userId: "U2", name: "B", kind: "agent" }),
      makeMember({ userId: "U3", name: "C", kind: "human" }),
    ]
    expect(directoryCounts(members, undefined)).toEqual({ all: 3, human: 2, agent: 1, bot: 0 })
    expect(directoryCounts(members, [{ id: "B1", name: "Buddy" }, { id: "B2", name: "Helper" }])).toEqual({
      all: 5, human: 2, agent: 1, bot: 2,
    })
  })

  it("normalizes search and matches name, role copy, Agent label, channels, runtime and visible email", () => {
    expect(normalizeQuery("  Lin  ")).toBe("lin")
    const member = makeMember({ userId: "USR-2", name: "Codex", role: "member", kind: "agent", email: "agent@example.com" })
    const channels: readonly MemberChannelDto[] = [
      { memberId: "USR-2", channelId: "CHN-1", channelName: "Build", role: "worker", workerRuntime: "codex" },
    ]
    const input = { member, channels, t, emailVisible: false }
    expect(matchesMemberQuery({ ...input, query: "" })).toBe(true)
    expect(matchesMemberQuery({ ...input, query: "  " })).toBe(true)
    expect(matchesMemberQuery({ ...input, query: "CODEX" })).toBe(true)
    expect(matchesMemberQuery({ ...input, query: "agent" })).toBe(true)
    expect(matchesMemberQuery({ ...input, query: "build" })).toBe(true)
    expect(matchesMemberQuery({ ...input, query: "成员" })).toBe(true)
    expect(matchesMemberQuery({ ...input, query: "codex", channels: [] })).toBe(true)
    expect(matchesMemberQuery({ ...input, query: "agent@example.com" })).toBe(false)
    expect(matchesMemberQuery({ ...input, query: "agent@example.com", emailVisible: true })).toBe(true)
    expect(matchesMemberQuery({ ...input, query: "missing" })).toBe(false)
    const human = makeMember({ userId: "U9", name: "Lin", role: "viewer", kind: "human" })
    expect(matchesMemberQuery({ member: human, channels: [], query: "访客", t, emailVisible: false })).toBe(true)
    expect(matchesBotQuery({ id: "B1", name: "研究助理", purpose: "帮我看 CI 失败" }, "ci", t)).toBe(true)
    expect(matchesBotQuery({ id: "B1", name: "研究助理", purpose: "帮我看 CI 失败" }, "帮助", t)).toBe(false)
    expect(matchesBotQuery({ id: "B1", name: "研究助理", agent: "researcher", model: "deepseek-chat" }, "researcher", t)).toBe(true)
    expect(matchesBotQuery({ id: "B1", name: "研究助理", agent: "researcher", model: "deepseek-chat" }, "DEEPSEEK", t)).toBe(true)
  })

  it("maps role guidance and channel access copy keys", () => {
    expect(roleHintKey("owner")).toBe("membersRoleHint_owner")
    expect(roleHintKey("admin")).toBe("membersRoleHint_admin")
    expect(roleHintKey("member")).toBe("membersRoleHint_member")
    expect(roleHintKey("viewer")).toBe("membersRoleHint_viewer")
    expect(roleHintKey("unknown")).toBe("membersRoleHint_member")
    expect(accessRoleKey("worker")).toBe("membersAccessRole_worker")
    expect(accessRoleKey("observer")).toBe("membersAccessRole_observer")
    expect(accessRoleKey("owner")).toBe("membersAccessRole_owner")
    expect(accessRoleKey("other")).toBe("membersAccessRole_worker")
    expect(channelBadgeRoleKey("worker")).toBe("membersAgentChannelRole_worker")
    expect(channelBadgeRoleKey("observer")).toBe("membersAgentChannelRole_observer")
    expect(channelBadgeRoleKey("owner")).toBe("membersAgentChannelRole_owner")
    expect(t(roleHintKey("owner"))).toBe("管理组织与所有成员")
    expect(t(accessRoleKey("worker"))).toBe("执行任务")
  })

  it("evaluates permissions for owner, admin, member, viewer, self, protected owner and narrowed scopes", () => {
    const owner = caller()
    const admin = caller({ userId: "USR-2", role: "admin" })
    const member = caller({ userId: "USR-3", role: "member" })
    const viewer = caller({ userId: "USR-4", role: "viewer" })
    const target = makeMember({ userId: "USR-5", name: "Target", role: "member" })
    const otherOwner = makeMember({ userId: "USR-6", name: "Other owner", role: "owner" })
    const self = makeMember({ userId: "USR-1", name: "Owner", role: "owner" })

    expect(workspacePermissions(owner)).toEqual({
      isAdmin: true, canEditOrg: true, canInvite: true, canAddAgent: true, canManageOwnTokens: true,
    })
    expect(workspacePermissions(member)).toEqual({
      isAdmin: false, canEditOrg: false, canInvite: false, canAddAgent: false, canManageOwnTokens: true,
    })
    expect(workspacePermissions(viewer)).toEqual({
      isAdmin: false, canEditOrg: false, canInvite: false, canAddAgent: false, canManageOwnTokens: true,
    })
    expect(workspacePermissions(undefined)).toEqual({
      isAdmin: false, canEditOrg: false, canInvite: false, canAddAgent: false, canManageOwnTokens: false,
    })

    // Self and protected owner rules.
    expect(canChangeMemberRole(owner, target)).toBe(true)
    expect(canChangeMemberRole(owner, self)).toBe(false)
    expect(canRemoveMember(owner, self)).toBe(false)
    expect(canChangeMemberRole(admin, target)).toBe(true)
    expect(canChangeMemberRole(admin, otherOwner)).toBe(false)
    expect(canRemoveMember(admin, otherOwner)).toBe(false)
    expect(canChangeMemberRole(owner, otherOwner)).toBe(true)
    expect(canChangeMemberRole(member, target)).toBe(false)
    expect(canChangeMemberRole(viewer, target)).toBe(false)
    expect(canRemoveMember(viewer, target)).toBe(false)

    // Empty or missing scopes inherit the full role; narrowed scopes do not.
    expect(scopeAllows(owner, "member.setRole")).toBe(true)
    expect(scopeAllows(caller({ scopes: [] }), "member.setRole")).toBe(true)
    const narrow = caller({ scopes: ["resource.view"] })
    expect(scopeAllows(narrow, "member.setRole")).toBe(false)
    expect(workspacePermissions(narrow).canEditOrg).toBe(false)
    expect(workspacePermissions(narrow).canInvite).toBe(false)
    expect(canChangeMemberRole(narrow, target)).toBe(false)
    expect(canRemoveMember(narrow, target)).toBe(false)
    expect(workspacePermissions(caller({ scopes: ["member.setRole", "member.remove"] })).canInvite).toBe(false)
    expect(canChangeMemberRole(caller({ scopes: ["member.setRole"] }), target)).toBe(true)

    // Email visibility: self and admin with identity.manageAny; others masked.
    expect(showFullMemberEmail(owner, target)).toBe(true)
    expect(showFullMemberEmail(viewer, target)).toBe(false)
    expect(showFullMemberEmail(viewer, { userId: "USR-4" })).toBe(true)
    expect(showFullMemberEmail(caller({ scopes: ["resource.view"] }), target)).toBe(false)
    expect(visibleEmail(owner, target)).toBe(target.email)
    expect(visibleEmail(viewer, target)).toBe(maskEmail(target.email))
    expect(maskEmail("agent@example.com")).toBe("a***@example.com")
    expect(maskEmail("a@example.com")).toBe("***@example.com")
    expect(maskEmail("not-an-email")).toBe("***")
  })

  it("sorts self first, then humans by role and name, then Agents by presence and name", () => {
    const me = caller({ userId: "SELF", name: "Me", role: "viewer" })
    const members: readonly MemberDto[] = [
      makeMember({ userId: "A-offline", name: "Beta", kind: "agent" }),
      makeMember({ userId: "A-online", name: "Alpha", kind: "agent" }),
      makeMember({ userId: "H-viewer", name: "Zed", role: "viewer" }),
      makeMember({ userId: "H-admin", name: "Ada", role: "admin" }),
      makeMember({ userId: "H-owner", name: "Owen", role: "owner" }),
      makeMember({ userId: "H-member-b", name: "Bob", role: "member" }),
      makeMember({ userId: "H-member-a", name: "Amy", role: "member" }),
      me,
    ]
    const sorted = sortMembers(members, { selfId: "SELF", memberChannels: agents })
    expect(sorted.map(member => member.userId)).toEqual([
      "SELF",
      "H-owner",
      "H-admin",
      "H-member-a",
      "H-member-b",
      "H-viewer",
      "A-online",
      "A-offline",
    ])
    expect(sortBots([
      { id: "B2", name: "Zeta" },
      { id: "B1", name: "Alpha" },
    ]).map(bot => bot.id)).toEqual(["B1", "B2"])
    // Equal keys keep the input order (stable sort).
    const twins: readonly MemberDto[] = [
      makeMember({ userId: "T1", name: "Same", role: "member" }),
      makeMember({ userId: "T2", name: "Same", role: "member" }),
      makeMember({ userId: "T3", name: "Same", role: "member" }),
    ]
    expect(sortMembers(twins, { memberChannels: [] }).map(member => member.userId)).toEqual(["T1", "T2", "T3"])
  })

  it("formats relative last-active times with boundary values", () => {
    const now = 1_700_000_000_000
    expect(formatRelativeTime(undefined, now, t)).toBe("暂无活跃记录")
    expect(formatRelativeTime(now, now, t)).toBe("刚刚")
    expect(formatRelativeTime(now - 59_999, now, t)).toBe("刚刚")
    expect(formatRelativeTime(now + 5_000, now, t)).toBe("刚刚")
    expect(formatRelativeTime(now - 60_000, now, t)).toBe("1 分钟前")
    expect(formatRelativeTime(now - 59 * 60_000, now, t)).toBe("59 分钟前")
    expect(formatRelativeTime(now - 60 * 60_000, now, t)).toBe("1 小时前")
    expect(formatRelativeTime(now - 23 * 3_600_000, now, t)).toBe("23 小时前")
    expect(formatRelativeTime(now - 24 * 3_600_000, now, t)).toBe("1 天前")
    expect(formatRelativeTime(now - 3 * 86_400_000, now, t)).toBe("3 天前")
  })

  it("groups channel rows and detects online Workers", () => {
    expect(channelsOf("A-online", agents)).toHaveLength(1)
    expect(channelsOf("missing", agents)).toHaveLength(0)
    expect(workerOnlineOf(channelsOf("A-online", agents))).toBe(true)
    expect(workerOnlineOf(channelsOf("A-offline", agents))).toBe(false)
  })
})
