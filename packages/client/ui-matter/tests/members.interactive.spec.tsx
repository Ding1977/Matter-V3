// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { MatterIssueSource } from "../src/client/contract/index.ts"
import type {
  AgentChannelOptionDto,
  InviteDto,
  MemberChannelDto,
  MemberDto,
  PersonalTokenDto,
  WhoAmIDto,
  WorkspaceDto,
} from "@matter/identity-controller/types"
import { createTranslator } from "../src/client/locale.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import { installDomShims } from "./dom-env.ts"
import { MembersSection } from "../src/client/views/MembersSection.tsx"

const t = createTranslator()
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  installDomShims()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  document.body.querySelectorAll('[role="dialog"]').forEach((node) => { node.remove() })
})

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

async function click(element: Element | null | undefined): Promise<void> {
  expect(element).toBeTruthy()
  await act(async () => {
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  })
}

/** Full browser pointer sequence for menus, dialogs and folds. */
async function pointerClick(element: Element | null | undefined): Promise<void> {
  expect(element).toBeTruthy()
  await act(async () => {
    element?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }))
    element?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }))
  })
  await flush()
  await act(async () => {
    element?.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, cancelable: true, button: 0 }))
    element?.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0 }))
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }))
  })
  await flush()
}

async function type(input: HTMLInputElement | null | undefined, value: string): Promise<void> {
  expect(input).toBeTruthy()
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set
  await act(async () => {
    setter?.call(input, value)
    input?.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

async function selectValue(select: HTMLSelectElement | null | undefined, value: string): Promise<void> {
  expect(select).toBeTruthy()
  const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value")?.set
  await act(async () => {
    setter?.call(select, value)
    select?.dispatchEvent(new Event("change", { bubbles: true }))
  })
}

function buttonWith(text: string, within?: ParentNode): HTMLButtonElement | undefined {
  return Array.from((within ?? document).querySelectorAll("button")).find(button => button.textContent?.includes(text))
}

function dialog(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[role="dialog"]')
}

/** Build a fake identity source with mutable members, invites and tokens. */
function identitySource() {
  const me: WhoAmIDto = {
    workspaceId: "WS-1", userId: "USR-1", email: "owner@example.com", name: "Owner",
    role: "owner", kind: "human", status: "active",
  }
  const members: MemberDto[] = [
    me,
    {
      workspaceId: "WS-1", userId: "USR-2", email: "agent@example.com", name: "Bot",
      role: "member", kind: "agent", status: "active",
    },
  ]
  const invites: InviteDto[] = [
    {
      inviteId: "INV-1", workspaceId: "WS-1", email: "new@example.com", role: "member",
      expiresAt: 100, createdBy: "USR-1", createdAt: 1,
    },
  ]
  const tokens: PersonalTokenDto[] = [
    {
      tokenId: "PAT-1", userId: "USR-1", name: "cli", scopes: ["resource.view"],
      createdAt: 1,
    },
  ]
  let workspace: WorkspaceDto = {
    workspaceId: "WS-1", name: "Acme", slug: "acme", description: "Delivery", createdAt: 1, updatedAt: 1,
  }
  const channels: AgentChannelOptionDto[] = [
    { channelId: "CHN-1", name: "Build", role: "owner", canManage: true },
    { channelId: "CHN-2", name: "Observe", role: "worker", canManage: false },
  ]
  const memberChannels: MemberChannelDto[] = [
    { memberId: "USR-2", channelId: "CHN-1", channelName: "Build", role: "worker", workerRegistered: true, workerOnline: true, workerRuntime: "codex", workerLastHeartbeatAt: 900 },
  ]
  const calls: Record<string, unknown[]> = {
    setMemberRole: [], removeMember: [], setAccountStatus: [], inviteMember: [], revokeInvite: [],
    createOwnToken: [], rotateOwnToken: [], revokeOwnToken: [], updateWorkspace: [], registerAgent: [], createAgentRegistrationCode: [],
    listUserTokens: [], listUserSessions: [], listOwnSessions: [], listUserExternalIdentities: [], listOwnExternalIdentities: [],
  }
  const source: MatterIssueSource = {
    ...createSampleIssueSource(),
    whoami: vi.fn(() => Promise.resolve(me)),
    getWorkspace: vi.fn(() => Promise.resolve({ ...workspace })),
    updateWorkspace: vi.fn((request) => {
      calls["updateWorkspace"]?.push(request)
      workspace = { ...workspace, ...request, updatedAt: 2 }
      return Promise.resolve({ ...workspace })
    }),
    createAgentRegistrationCode: vi.fn((request) => {
      calls["createAgentRegistrationCode"]?.push(request)
      return Promise.resolve({
        codeId: "ARC-1", code: "register-code-secret", workspaceId: "WS-1",
        channelId: request.channelId, channelRole: request.channelRole ?? "worker",
        role: request.role ?? "member", scopes: ["channel.work"], expiresAt: 999, createdAt: 1,
      })
    }),
    listAgentChannels: vi.fn(() => Promise.resolve([...channels])),
    listMemberChannels: vi.fn(() => Promise.resolve([...memberChannels])),
    registerAgent: vi.fn((request) => {
      calls["registerAgent"]?.push(request)
      const member: MemberDto = {
        workspaceId: "WS-1", userId: "USR-9", email: request.email ?? "agent-1@agents.matter.local",
        name: request.name, role: request.role ?? "member", kind: "agent", status: "active",
      }
      members.push(member)
      memberChannels.push({
        memberId: "USR-9", channelId: request.channelId, channelName: "Build", role: request.channelRole ?? "worker",
      })
      return Promise.resolve({
        member, token: { tokenId: "PAT-9", token: "agent-secret-token" },
        channelId: request.channelId, channelRole: request.channelRole ?? "worker",
      })
    }),
    listMembers: vi.fn(() => Promise.resolve([...members])),
    inviteMember: vi.fn((request) => {
      calls["inviteMember"]?.push(request)
      invites.push({
        inviteId: "INV-2", workspaceId: "WS-1", email: request.email, role: request.role,
        expiresAt: 200, createdBy: "USR-1", createdAt: 2,
      })
      return Promise.resolve({
        inviteId: "INV-2", workspaceId: "WS-1", email: request.email, role: request.role,
        expiresAt: 200, createdBy: "USR-1", createdAt: 2, token: "invite-secret-token",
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
      return Promise.resolve(member === undefined ? me : { ...member })
    }),
    listOwnTokens: vi.fn(() => Promise.resolve([...tokens])),
    createOwnToken: vi.fn((request) => {
      calls["createOwnToken"]?.push(request)
      tokens.push({
        tokenId: "PAT-2", userId: "USR-1", name: request.name, scopes: request.scopes ?? [], createdAt: 2,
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
        tokenId: "PAT-3", token: "rotated-secret", previousTokenId: request.tokenId,
      })
    }),
    listUserTokens: vi.fn((userId: string) => { calls["listUserTokens"]?.push(userId); return Promise.resolve([...tokens]) }),
    listOwnSessions: vi.fn(() => { calls["listOwnSessions"]?.push("self"); return Promise.resolve([]) }),
    listUserSessions: vi.fn((userId: string) => { calls["listUserSessions"]?.push(userId); return Promise.resolve([]) }),
    listOwnExternalIdentities: vi.fn(() => { calls["listOwnExternalIdentities"]?.push("self"); return Promise.resolve([]) }),
    listUserExternalIdentities: vi.fn((userId: string) => { calls["listUserExternalIdentities"]?.push(userId); return Promise.resolve([]) }),
  }
  return { source, calls, members, invites, tokens }
}

describe("MembersSection", () => {
  it("shows a connection hint when the source has no identity port", async () => {
    await act(async () => {
      root.render(<MembersSection source={createSampleIssueSource()} t={t} />)
    })
    await flush()
    expect(container.textContent).toContain("成员管理未连接")
  })

  it("shows and updates the organization profile for owner/admin", async () => {
    const fake = identitySource()
    await act(async () => {
      root.render(<MembersSection source={fake.source} t={t} />)
    })
    await flush()
    expect(container.querySelector('[data-org-settings="WS-1"]')).toBeTruthy()
    await pointerClick(container.querySelector("[data-org-edit]"))
    const section = dialog()
    expect(section?.getAttribute("data-org-settings")).toBe("WS-1")
    expect(section?.textContent).toContain("acme")
    expect(section?.querySelector<HTMLInputElement>('input[aria-label="组织名称"]')?.value).toBe("Acme")
    await type(section?.querySelector<HTMLInputElement>('input[aria-label="组织名称"]'), "Acme Delivery")
    await type(section?.querySelector<HTMLInputElement>('input[aria-label="组织描述"]'), "One instance, one organization")
    await click(buttonWith("保存组织信息", section ?? undefined))
    await flush()
    expect(fake.calls["updateWorkspace"]).toEqual([
      { name: "Acme Delivery", description: "One instance, one organization" },
    ])
    await pointerClick(container.querySelector("[data-org-edit]"))
    const reopened = dialog()
    expect(reopened?.getAttribute("data-org-settings")).toBe("WS-1")
    expect(reopened?.querySelector<HTMLInputElement>('input[aria-label="组织名称"]')?.value).toBe("Acme Delivery")
    expect(reopened?.querySelector<HTMLInputElement>('input[aria-label="组织描述"]')?.value).toBe("One instance, one organization")
  })

  it("shows Agent badges, channel chips and registers an Agent with a one-time token", async () => {
    const fake = identitySource()
    await act(async () => {
      root.render(<MembersSection source={fake.source} t={t} />)
    })
    await flush()
    const botRow = container.querySelector('[data-member-row="USR-2"]')
    expect(botRow?.querySelector('[data-agent-badge="true"]')).toBeTruthy()
    expect(botRow?.querySelector('[data-member-channels="USR-2"]')?.textContent).toContain("#Build · Worker")
    expect(botRow?.querySelector('[data-worker-status="online"]')?.textContent).toContain("Worker 在线")

    await pointerClick(container.querySelector("[data-add-member-menu]"))
    await pointerClick(buttonWith("添加 Agent", document.querySelector('[role="menu"]') ?? undefined))
    expect(dialog()?.querySelector("[data-agent-form]")).toBeTruthy()
    await type(dialog()?.querySelector<HTMLInputElement>('input[aria-label="Agent 名称"]'), "Codex")
    await click(buttonWith("下一步", dialog() ?? undefined))
    expect(dialog()?.querySelector('[data-agent-step="2"]')).toBeTruthy()
    await selectValue(dialog()?.querySelector<HTMLSelectElement>('select[aria-label="所属频道（你管理的频道）"]'), "CHN-1")
    await click(buttonWith("下一步", dialog() ?? undefined))
    expect(dialog()?.querySelector('[data-agent-step="3"]')).toBeTruthy()
    await pointerClick(dialog()?.querySelector('input[name="matter-agent-method"][value="direct"]'))
    await click(buttonWith("注册 Agent", dialog() ?? undefined))
    await flush()
    expect(fake.calls["registerAgent"]).toEqual([
      expect.objectContaining({
        name: "Codex", role: "member", channelId: "CHN-1", channelRole: "worker",
      }),
    ])
    expect(document.querySelector('[data-member-secret="agent"]')?.textContent).toContain("agent-secret-token")
    await pointerClick(buttonWith("完成", dialog() ?? undefined))
    await pointerClick(container.querySelector("[data-add-member-menu]"))
    await pointerClick(buttonWith("添加 Agent", document.querySelector('[role="menu"]') ?? undefined))
    await type(dialog()?.querySelector<HTMLInputElement>('input[aria-label="Agent 名称"]'), "Codex")
    await click(buttonWith("下一步", dialog() ?? undefined))
    await selectValue(dialog()?.querySelector<HTMLSelectElement>('select[aria-label="所属频道（你管理的频道）"]'), "CHN-1")
    await click(buttonWith("下一步", dialog() ?? undefined))
    await click(buttonWith("生成注册码", dialog() ?? undefined))
    await flush()
    expect(fake.calls["createAgentRegistrationCode"]).toEqual([
      expect.objectContaining({ channelId: "CHN-1", role: "member", channelRole: "worker" }),
    ])
    expect(document.querySelector('[data-member-secret="registration"]')?.textContent).toContain("register-code-secret")
    await pointerClick(buttonWith("完成", dialog() ?? undefined))
    const agentRow = container.querySelector('[data-member-row="USR-9"]')
    expect(agentRow?.textContent).toContain("Codex")
    expect(agentRow?.querySelector('[data-agent-badge="true"]')).toBeTruthy()
    expect(agentRow?.querySelector('[data-member-channels="USR-9"]')?.textContent).toContain("#Build · Worker")
    expect(agentRow?.querySelector('[data-worker-status="offline"]')?.textContent).toContain("Worker 离线")
  })

  it("lists members, changes roles, removes members and manages invites", async () => {
    const fake = identitySource()
    await act(async () => {
      root.render(<MembersSection source={fake.source} t={t} />)
    })
    await flush()
    expect(container.textContent).toContain("Owner")
    expect(container.querySelector('[data-member-row="USR-2"]')?.textContent).toContain("Agent")
    expect(container.querySelector('[data-invite-row="INV-1"]')?.textContent).toContain("new@example.com")

    // The member email moved from the row into the detail page overview / advanced block.
    await pointerClick(container.querySelector('[data-member-row="USR-2"]'))
    expect(container.querySelector('[data-member-detail-state="ready"]')).toBeTruthy()
    expect(container.textContent).toContain("agent@example.com")
    await pointerClick(container.querySelector("[data-member-detail-back]"))

    // Self and owner rows cannot be removed by the owner; admin/owner can change another member's role.
    await pointerClick(container.querySelector('[data-member-row="USR-2"] [data-member-menu]'))
    await pointerClick(buttonWith("修改角色", container.querySelector('[data-member-menu-list]') ?? undefined))
    const roleDialog = dialog()
    await selectValue(roleDialog?.querySelector<HTMLSelectElement>('select[aria-label="新角色"]'), "admin")
    await pointerClick(roleDialog?.querySelector("[data-confirm-role]"))
    await flush()
    expect(fake.calls["setMemberRole"]).toEqual([{ userId: "USR-2", role: "admin" }])
    expect(fake.members.find(member => member.userId === "USR-2")?.role).toBe("admin")
    await flush()

    await pointerClick(container.querySelector('[data-member-row="USR-2"] [data-member-menu]'))
    await pointerClick(buttonWith("移除", container.querySelector('[data-member-menu-list]') ?? undefined))
    await pointerClick(dialog()?.querySelector("[data-confirm-remove]"))
    await flush()
    expect(fake.calls["removeMember"]).toEqual(["USR-2"])
    expect(container.querySelector('[data-member-row="USR-2"]')).toBeNull()

    await pointerClick(container.querySelector('[data-members-invites] button[aria-controls="members-invites-panel"]'))
    await click(buttonWith("撤销邀请", container.querySelector('[data-invite-row="INV-1"]')!))
    await flush()
    expect(fake.calls["revokeInvite"]).toEqual(["INV-1"])
    expect(container.querySelector('[data-invite-row="INV-1"]')).toBeNull()

    await pointerClick(container.querySelector("[data-add-member-menu]"))
    await pointerClick(buttonWith("邀请成员", document.querySelector('[role="menu"]') ?? undefined))
    const emailInput = dialog()?.querySelector<HTMLInputElement>('input[aria-label="邀请邮箱"]')
    await type(emailInput, "invitee@example.com")
    await click(buttonWith("生成邀请", dialog() ?? undefined))
    await flush()
    expect(fake.calls["inviteMember"]).toEqual([
      expect.objectContaining({ email: "invitee@example.com", role: "member" }),
    ])
    expect(document.querySelector('[data-member-secret="invite"]')?.textContent).toContain("invite-secret-token")
    await pointerClick(buttonWith("完成", dialog() ?? undefined))
    expect(container.querySelector('[data-invite-row="INV-2"]')?.textContent).toContain("invitee@example.com")
  })

  it("creates, lists, rotates and revokes personal tokens with secrets shown once", async () => {
    const fake = identitySource()
    await act(async () => {
      root.render(<MembersSection source={fake.source} t={t} />)
    })
    await flush()
    await pointerClick(container.querySelector("[data-members-developer-toggle]"))
    expect(container.querySelector("[data-members-developer-toggle]")?.getAttribute("aria-expanded")).toBe("true")
    expect(container.querySelector('[data-token-row="PAT-1"]')?.textContent).toContain("cli")
    expect(container.querySelector('[data-token-row="PAT-1"]')?.textContent).toContain("resource.view")

    await type(container.querySelector<HTMLInputElement>('input[aria-label="令牌名称"]'), "ci")
    await pointerClick(container.querySelector('[data-token-scope="resource.view"]'))
    await pointerClick(container.querySelector('[data-token-scope="issue.write"]'))
    await click(buttonWith("创建令牌"))
    await flush()
    expect(fake.calls["createOwnToken"]).toEqual([
      expect.objectContaining({ name: "ci", scopes: ["resource.view", "issue.write"] }),
    ])
    expect(container.querySelector('[data-member-secret="token"]')?.textContent).toContain("pat-secret-token")
    expect(container.querySelector('[data-token-row="PAT-2"]')?.textContent).toContain("ci")

    await click(buttonWith("轮换", container.querySelector('[data-token-row="PAT-1"]')!))
    await flush()
    expect(fake.calls["rotateOwnToken"]).toEqual([
      expect.objectContaining({ tokenId: "PAT-1", scopes: ["resource.view"] }),
    ])
    expect(container.querySelector('[data-member-secret="token"]')?.textContent).toContain("rotated-secret")

    await click(buttonWith("撤销", container.querySelector('[data-token-row="PAT-2"]')!))
    await flush()
    expect(fake.calls["revokeOwnToken"]).toEqual(["PAT-2"])
    expect(container.querySelector('[data-token-row="PAT-2"]')?.textContent).toContain("已撤销")
  })
})
