/**
 * Shared mutable identity-source fixture for the P0 member directory and
 * detail tests. Mirrors the interactive spec fixture with optional members,
 * roles, Bot projection, rejected channel reads and narrowed token scopes.
 */

import { vi } from "vitest"
import type {
  AgentChannelOptionDto,
  ExternalIdentityDto,
  InviteDto,
  MemberActivityItemDto,
  MemberChannelDto,
  MemberDirectoryDto,
  MemberDirectoryEntryDto,
  MemberDto,
  MemberProfileDto,
  MemberWorkerDto,
  PersonalTokenDto,
  SessionDto,
  WhoAmIDto,
  WorkspaceDto,
} from "@matter/identity-controller/types"
import type { BotDetailDto, BotSummaryDto, MatterIssueSource } from "../src/client/contract/index.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"

/** Minimal Bot projection used by directory tests when `listBots` exists. */
export type FixtureBot = BotSummaryDto
/** Bot detail projection injected by Bot tests. */
export type FixtureBotDetail = BotDetailDto

/** Options to shape the fixture per test. */
export interface MembersFixtureOptions {
  /** Caller identity overrides. */
  readonly me?: Partial<WhoAmIDto>
  /** Explicit member list (replaces the default directory). */
  readonly members?: readonly MemberDto[]
  /** Explicit invitation rows. */
  readonly invites?: readonly InviteDto[]
  /** Explicit token rows. */
  readonly tokens?: readonly PersonalTokenDto[]
  /** Channels visible to the caller. */
  readonly channels?: readonly AgentChannelOptionDto[]
  /** Member channel participation rows. */
  readonly memberChannels?: readonly MemberChannelDto[]
  /** Workspace profile overrides. */
  readonly workspace?: Partial<WorkspaceDto>
  /** Opt-in Bot summaries returned by listBots. */
  readonly bots?: readonly BotSummaryDto[]
  /** Optional read-only Bot projection port. */
  readonly listBots?: () => Promise<readonly BotSummaryDto[]>
  /** Optional Bot detail projection port. */
  readonly getBot?: (botId: string) => Promise<BotDetailDto>
  /** Bot detail rows keyed by id; installs getBot when present. */
  readonly botDetails?: Readonly<Record<string, BotDetailDto>>
  /** Reject `listMemberChannels` to simulate narrow credentials. */
  readonly rejectMemberChannels?: boolean
  /** Omit write ports to check read-only degradation. */
  readonly readOnlyPorts?: boolean
  /** Omit the P1 directory/profile ports to exercise the legacy fallback. */
  readonly legacyDirectory?: boolean
  /** Reject `listMemberDirectory` to exercise fallback-on-failure. */
  readonly rejectMemberDirectory?: boolean
  /** Override the aggregated directory response. */
  readonly listMemberDirectory?: () => Promise<MemberDirectoryDto>
  /** Override one profile response. */
  readonly getMemberProfile?: (userId: string) => Promise<MemberProfileDto>
  /** Joined instants keyed by member id in the aggregated directory. */
  readonly joinedAt?: Readonly<Record<string, number>>
  /** Last-active instants keyed by member id in the aggregated directory. */
  readonly lastActiveAt?: Readonly<Record<string, number>>
  /** Safe activity slices keyed by member id in the profile. */
  readonly activity?: Readonly<Record<string, readonly MemberActivityItemDto[]>>
  /** Account data that profiles expose only under the matching permission. */
  readonly profileExtras?: Readonly<Record<string, {
    readonly tokenCount?: number
    readonly sessionCount?: number
    readonly externalIdentities?: NonNullable<MemberProfileDto["externalIdentities"]>
  }>>
  /** Personal token details returned by `listUserTokens`. */
  readonly userTokens?: Readonly<Record<string, readonly PersonalTokenDto[]>>
  /** Login session details returned by `listUserSessions`. */
  readonly userSessions?: Readonly<Record<string, readonly SessionDto[]>>
  /** External identity details returned by `listUserExternalIdentities`. */
  readonly userExternalIdentities?: Readonly<Record<string, readonly ExternalIdentityDto[]>>
  /** Expiry instant of issued registration codes. */
  readonly agentRegistrationExpiresAt?: number
}

const DEFAULT_JOINED_AT = 1_767_225_600_000

function maskFixtureEmail(email: string): string {
  const at = email.indexOf("@")
  if (at <= 0 || at !== email.lastIndexOf("@")) return "***"
  const local = email.slice(0, at)
  const domain = email.slice(at + 1)
  if (local.length <= 1 || domain === "") return "***"
  return `${local.slice(0, 1)}***@${domain}`
}

function fixtureCan(me: WhoAmIDto, action: string): boolean {
  if (me.scopes !== undefined && me.scopes.length > 0 && !me.scopes.includes(action)) return false
  const admin = me.role === "owner" || me.role === "admin"
  if (action === "token.manageAny" || action === "identity.manageAny" || action === "member.setRole" || action === "member.remove") {
    return admin
  }
  return true
}

function workerOfRows(memberId: string, rows: readonly MemberChannelDto[]): MemberWorkerDto | undefined {
  const mine = rows.filter(row => row.memberId === memberId && row.workerRegistered === true)
  const first = mine[0]
  if (first === undefined) return undefined
  return {
    registered: true,
    online: mine.some(row => row.workerOnline === true),
    ...(first.workerRuntime === undefined ? {} : { runtime: first.workerRuntime }),
    ...(first.workerLastHeartbeatAt === undefined ? {} : { lastHeartbeatAt: first.workerLastHeartbeatAt }),
  }
}

/** Built fixture with mutable arrays and recorded calls. */
export interface MembersFixture {
  readonly source: MatterIssueSource
  readonly calls: Record<string, unknown[]>
  readonly members: MemberDto[]
  readonly invites: InviteDto[]
  readonly tokens: PersonalTokenDto[]
  readonly memberChannels: MemberChannelDto[]
}

/**
 * Build a workspace member with defaults.
 * @param input - required id and name plus member overrides.
 * @returns member row.
 */
export function makeMember(input: Pick<MemberDto, "userId" | "name"> & Partial<MemberDto>): MemberDto {
  return {
    workspaceId: "WS-1",
    email: `${input.userId.toLowerCase()}@example.com`,
    role: "member",
    kind: "human",
    status: "active",
    ...input,
  }
}

/**
 * Build a fake identity source for directory/detail tests.
 * @param options - overrides for caller, data and available ports.
 * @returns fixture with source, mutable arrays and call recording.
 */
export function createMembersFixture(options: MembersFixtureOptions = {}): MembersFixture {
  const defaultMe: WhoAmIDto = {
    workspaceId: "WS-1",
    userId: "USR-1",
    email: "owner@example.com",
    name: "Owner",
    role: "owner",
    kind: "human",
    status: "active",
    ...options.me,
  }
  const members: MemberDto[] = options.members === undefined
    ? [
      defaultMe,
      makeMember({ userId: "USR-3", name: "Lin", role: "admin", email: "lin@example.com" }),
      makeMember({ userId: "USR-4", name: "Mia", role: "member", email: "mia@example.com" }),
      makeMember({
        userId: "USR-2",
        name: "Codex",
        role: "member",
        kind: "agent",
        email: "agent@example.com",
      }),
    ]
    : [...options.members]
  const invites: InviteDto[] = options.invites === undefined
    ? [{
      inviteId: "INV-1",
      workspaceId: "WS-1",
      email: "new@example.com",
      role: "member",
      expiresAt: 100,
      createdBy: "USR-1",
      createdAt: 1,
    }]
    : [...options.invites]
  const tokens: PersonalTokenDto[] = options.tokens === undefined
    ? [{ tokenId: "PAT-1", userId: "USR-1", name: "cli", scopes: ["resource.view"], createdAt: 1 }]
    : [...options.tokens]
  const channels: readonly AgentChannelOptionDto[] = options.channels === undefined
    ? [
      { channelId: "CHN-1", name: "Build", role: "owner", canManage: true },
      { channelId: "CHN-2", name: "Observe", role: "worker", canManage: false },
    ]
    : [...options.channels]
  const memberChannels: MemberChannelDto[] = options.memberChannels === undefined
    ? [{
      memberId: "USR-2",
      channelId: "CHN-1",
      channelName: "Build",
      role: "worker",
      workerRegistered: true,
      workerOnline: true,
      workerRuntime: "codex",
      workerLastHeartbeatAt: 900,
    }]
    : [...options.memberChannels]
  let workspace: WorkspaceDto = {
    workspaceId: "WS-1",
    name: "Acme",
    slug: "acme",
    description: "Delivery",
    createdAt: 1,
    updatedAt: 1,
    ...options.workspace,
  }
  const calls: Record<string, unknown[]> = {
    setMemberRole: [],
    removeMember: [],
    setAccountStatus: [],
    inviteMember: [],
    revokeInvite: [],
    createOwnToken: [],
    rotateOwnToken: [],
    revokeOwnToken: [],
    listOwnTokens: [],
    listUserTokens: [],
    listUserSessions: [],
    listUserExternalIdentities: [],
    listOwnSessions: [],
    listOwnExternalIdentities: [],
    updateWorkspace: [],
    registerAgent: [],
    createAgentRegistrationCode: [],
    listBots: [],
    getBot: [],
  }

  const base: MatterIssueSource = {
    ...createSampleIssueSource(),
    whoami: vi.fn(() => Promise.resolve({ ...defaultMe })),
    getWorkspace: vi.fn(() => Promise.resolve({ ...workspace })),
    updateWorkspace: vi.fn((request) => {
      calls["updateWorkspace"]?.push(request)
      workspace = { ...workspace, ...request, updatedAt: 2 }
      return Promise.resolve({ ...workspace })
    }),
    createAgentRegistrationCode: vi.fn((request) => {
      calls["createAgentRegistrationCode"]?.push(request)
      return Promise.resolve({
        codeId: "ARC-1",
        code: "register-code-secret",
        workspaceId: "WS-1",
        channelId: request.channelId,
        channelRole: request.channelRole ?? "worker",
        role: request.role ?? "member",
        scopes: ["channel.work"],
        expiresAt: options.agentRegistrationExpiresAt ?? 999,
        createdAt: 1,
      })
    }),
    listAgentChannels: vi.fn(() => Promise.resolve([...channels])),
    listMemberChannels: vi.fn(() => options.rejectMemberChannels === true
      ? Promise.reject(new Error("identity/forbidden"))
      : Promise.resolve([...memberChannels])),
    registerAgent: vi.fn((request) => {
      calls["registerAgent"]?.push(request)
      const member: MemberDto = {
        workspaceId: "WS-1",
        userId: "USR-9",
        email: request.email ?? "agent-1@agents.matter.local",
        name: request.name,
        role: request.role ?? "member",
        kind: "agent",
        status: "active",
      }
      members.push(member)
      memberChannels.push({
        memberId: "USR-9",
        channelId: request.channelId,
        channelName: "Build",
        role: request.channelRole ?? "worker",
      })
      return Promise.resolve({
        member,
        token: { tokenId: "PAT-9", token: "agent-secret-token" },
        channelId: request.channelId,
        channelRole: request.channelRole ?? "worker",
      })
    }),
    listMembers: vi.fn(() => Promise.resolve([...members])),
    inviteMember: vi.fn((request) => {
      calls["inviteMember"]?.push(request)
      invites.push({
        inviteId: "INV-2",
        workspaceId: "WS-1",
        email: request.email,
        role: request.role,
        expiresAt: 200,
        createdBy: "USR-1",
        createdAt: 2,
      })
      return Promise.resolve({
        inviteId: "INV-2",
        workspaceId: "WS-1",
        email: request.email,
        role: request.role,
        expiresAt: 200,
        createdBy: "USR-1",
        createdAt: 2,
        token: "invite-secret-token",
      })
    }),
    listInvites: vi.fn(() => Promise.resolve([...invites])),
    revokeInvite: vi.fn((inviteId: string) => {
      calls["revokeInvite"]?.push(inviteId)
      const index = invites.findIndex(invite => invite.inviteId === inviteId)
      if (index >= 0) invites.splice(index, 1)
      return Promise.resolve(true)
    }),
    setMemberRole: vi.fn((request) => {
      calls["setMemberRole"]?.push(request)
      const member = members.find(row => row.userId === request.userId)!
      ;(member as { role: string }).role = request.role
      return Promise.resolve({ ...member })
    }),
    removeMember: vi.fn((userId: string) => {
      calls["removeMember"]?.push(userId)
      const index = members.findIndex(member => member.userId === userId)
      if (index >= 0) members.splice(index, 1)
      return Promise.resolve(true)
    }),
    setAccountStatus: vi.fn((request) => {
      calls["setAccountStatus"]?.push(request)
      const member = members.find(row => row.userId === request.userId)
      if (member !== undefined) (member as { status: string }).status = request.status
      return Promise.resolve(member === undefined ? defaultMe : { ...member })
    }),
    listOwnTokens: vi.fn(() => Promise.resolve([...tokens])),
    createOwnToken: vi.fn((request) => {
      calls["createOwnToken"]?.push(request)
      tokens.push({
        tokenId: "PAT-2",
        userId: "USR-1",
        name: request.name,
        scopes: request.scopes ?? [],
        createdAt: 2,
      })
      return Promise.resolve({ tokenId: "PAT-2", token: "pat-secret-token" })
    }),
    revokeOwnToken: vi.fn((tokenId: string) => {
      calls["revokeOwnToken"]?.push(tokenId)
      const token = tokens.find(row => row.tokenId === tokenId)
      if (token !== undefined) (token as { revokedAt?: number }).revokedAt = 9
      return Promise.resolve(true)
    }),
    rotateOwnToken: vi.fn((request) => {
      calls["rotateOwnToken"]?.push(request)
      return Promise.resolve({
        tokenId: "PAT-3",
        token: "rotated-secret",
        previousTokenId: request.tokenId,
      })
    }),
    listUserTokens: vi.fn((userId: string) => {
      calls["listUserTokens"]?.push(userId)
      return Promise.resolve([...(options.userTokens?.[userId] ?? [])])
    }),
    listOwnSessions: vi.fn(() => {
      calls["listOwnSessions"]?.push("self")
      return Promise.resolve([...(options.userSessions?.[defaultMe.userId] ?? [])])
    }),
    listUserSessions: vi.fn((userId: string) => {
      calls["listUserSessions"]?.push(userId)
      return Promise.resolve([...(options.userSessions?.[userId] ?? [])])
    }),
    listOwnExternalIdentities: vi.fn(() => {
      calls["listOwnExternalIdentities"]?.push("self")
      return Promise.resolve([...(options.userExternalIdentities?.[defaultMe.userId] ?? [])])
    }),
    listUserExternalIdentities: vi.fn((userId: string) => {
      calls["listUserExternalIdentities"]?.push(userId)
      return Promise.resolve([...(options.userExternalIdentities?.[userId] ?? [])])
    }),
  }

  const directoryOf = (): MemberDirectoryDto => {
    const channelsVisible = options.rejectMemberChannels !== true
    const entries: MemberDirectoryEntryDto[] = members.map((member) => {
      const isSelf = defaultMe.userId === member.userId
      const emailVisible = isSelf || fixtureCan(defaultMe, "identity.manageAny")
      const joinedAt = options.joinedAt?.[member.userId] ?? DEFAULT_JOINED_AT
      const lastActiveAt = options.lastActiveAt?.[member.userId]
      const channels = channelsVisible ? memberChannels.filter(row => row.memberId === member.userId) : []
      const worker = channelsVisible ? workerOfRows(member.userId, memberChannels) : undefined
      return {
        member: emailVisible ? member : { ...member, email: maskFixtureEmail(member.email) },
        joinedAt,
        isSelf,
        channels,
        ...(worker === undefined ? {} : { worker }),
        ...(lastActiveAt === undefined ? {} : { lastActiveAt }),
        ...(emailVisible ? {} : { emailRedacted: true }),
      }
    })
    return { entries, channelsVisible }
  }
  const profileOf = (userId: string): MemberProfileDto => {
    const entry = directoryOf().entries.find(row => row.member.userId === userId)
    if (entry === undefined) throw new Error("identity/not-found")
    const raw = members.find(row => row.userId === userId)
    const email = raw?.email ?? ""
    const isSelf = defaultMe.userId === userId
    const emailVisible = isSelf || fixtureCan(defaultMe, "identity.manageAny")
    const countsVisible = fixtureCan(defaultMe, "token.manageAny") || (isSelf && fixtureCan(defaultMe, "token.manageOwn"))
    const identityVisible = fixtureCan(defaultMe, "identity.manageAny") || (isSelf && fixtureCan(defaultMe, "identity.manageOwn"))
    const extras = options.profileExtras?.[userId]
    const activity = options.activity?.[userId] ?? []
    return {
      ...entry,
      member: emailVisible ? { ...entry.member, email } : { ...entry.member, email: maskFixtureEmail(email) },
      ...(emailVisible ? { email } : {}),
      emailMasked: maskFixtureEmail(email),
      activity,
      ...(countsVisible && extras?.tokenCount !== undefined ? { tokenCount: extras.tokenCount } : {}),
      ...(countsVisible && extras?.sessionCount !== undefined ? { sessionCount: extras.sessionCount } : {}),
      ...(identityVisible && extras?.externalIdentities !== undefined ? { externalIdentities: extras.externalIdentities } : {}),
    }
  }
  base.listMemberDirectory = options.listMemberDirectory ?? vi.fn(() => {
    if (options.rejectMemberDirectory === true) return Promise.reject(new Error("identity/not-found"))
    return Promise.resolve(directoryOf())
  })
  base.getMemberProfile = options.getMemberProfile ?? vi.fn((userId: string) => Promise.resolve().then(() => profileOf(userId)))

  let source: MatterIssueSource = base
  if (options.readOnlyPorts === true) {
    delete base.updateWorkspace
    delete base.registerAgent
    delete base.createAgentRegistrationCode
    delete base.inviteMember
    delete base.revokeInvite
    delete base.setMemberRole
    delete base.removeMember
    delete base.setAccountStatus
    delete base.createOwnToken
    delete base.rotateOwnToken
    delete base.revokeOwnToken
  }
  if (options.legacyDirectory === true) {
    delete base.listMemberDirectory
    delete base.getMemberProfile
  }
  if (options.listBots !== undefined || options.bots !== undefined) {
    const listBots = options.listBots ?? (() => Promise.resolve([...(options.bots ?? [])]))
    base.listBots = vi.fn(() => {
      calls["listBots"]?.push(undefined)
      return listBots()
    })
  }
  if (options.getBot !== undefined || options.botDetails !== undefined) {
    const botDetails = options.botDetails
    const getBot = options.getBot ?? ((botId: string) => {
      const detail = botDetails?.[botId]
      return detail === undefined
        ? Promise.reject(new Error("matterBots/not-found"))
        : Promise.resolve(detail)
    })
    base.getBot = vi.fn((botId: string) => {
      calls["getBot"]?.push(botId)
      return getBot(botId)
    })
  }
  return { source, calls, members, invites, tokens, memberChannels }
}
