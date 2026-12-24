/**
 * Shared mutable identity-source fixture for the P0 member directory and
 * detail tests. Mirrors the interactive spec fixture with optional members,
 * roles, Bot projection, rejected channel reads and narrowed token scopes.
 */

import { vi } from "vitest"
import type {
  AgentChannelOptionDto,
  InviteDto,
  MemberChannelDto,
  MemberDto,
  PersonalTokenDto,
  WhoAmIDto,
  WorkspaceDto,
} from "@matter/identity-controller/types"
import type { MatterIssueSource } from "../src/client/contract/index.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"

/** Minimal Bot projection used by directory tests when `listBots` exists. */
export interface FixtureBot {
  readonly id: string
  readonly name: string
  readonly purpose?: string
}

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
  /** Optional read-only Bot projection port. */
  readonly listBots?: () => Promise<readonly FixtureBot[]>
  /** Reject `listMemberChannels` to simulate narrow credentials. */
  readonly rejectMemberChannels?: boolean
  /** Omit write ports to check read-only degradation. */
  readonly readOnlyPorts?: boolean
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
    inviteMember: [],
    revokeInvite: [],
    createOwnToken: [],
    rotateOwnToken: [],
    revokeOwnToken: [],
    updateWorkspace: [],
    registerAgent: [],
    createAgentRegistrationCode: [],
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
        expiresAt: 999,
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
  }

  let source: MatterIssueSource = base
  if (options.readOnlyPorts === true) {
    delete base.updateWorkspace
    delete base.registerAgent
    delete base.createAgentRegistrationCode
    delete base.inviteMember
    delete base.revokeInvite
    delete base.setMemberRole
    delete base.removeMember
    delete base.createOwnToken
    delete base.rotateOwnToken
    delete base.revokeOwnToken
  }
  if (options.listBots !== undefined) {
    const listBots = options.listBots
    source = Object.assign({}, base, { listBots }) as MatterIssueSource
  }
  return { source, calls, members, invites, tokens, memberChannels }
}
