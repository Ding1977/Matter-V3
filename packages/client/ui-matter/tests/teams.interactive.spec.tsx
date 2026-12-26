// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { MemberDto, WhoAmIDto } from "@matter/identity-controller/types"
import type { SetTeamMembersRequest, TeamDto, TeamListOptions, UpdateTeamRequest } from "@matter/team-controller/types"
import type { MatterIssueSource } from "../src/client/contract/index.ts"
import { createTranslator } from "../src/client/locale.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import { installDomShims } from "./dom-env.ts"
import { MatterCentralPage } from "../src/client/views/MatterCentralPage.tsx"
import { TeamDetailView } from "../src/client/views/TeamDetailView.tsx"
import { TeamsSection } from "../src/client/views/TeamsSection.tsx"

const t = createTranslator()
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  installDomShims()
  window.localStorage.clear()
  window.history.replaceState(null, "", "/")
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  document.querySelectorAll('[role="dialog"]').forEach(node => node.remove())
})

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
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

async function type(input: HTMLInputElement | HTMLSelectElement | null | undefined, value: string): Promise<void> {
  expect(input).toBeTruthy()
  if (input instanceof HTMLSelectElement) {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value")?.set
    await act(async () => {
      setter?.call(input, value)
      input.dispatchEvent(new Event("change", { bubbles: true }))
    })
    return
  }
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set
  await act(async () => {
    setter?.call(input, value)
    input?.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

function buttonWith(text: string, within: ParentNode = document): HTMLButtonElement | undefined {
  return Array.from(within.querySelectorAll("button")).find(button => button.textContent?.includes(text))
}

function inputByLabel(label: string, within: ParentNode = document): HTMLInputElement | null {
  return within.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)
}

function selectByLabel(label: string, within: ParentNode = document): HTMLSelectElement | null {
  return within.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)
}

function errorWith(code: string, message = code): Error {
  return Object.assign(new Error(message), { code })
}

const OWNER: WhoAmIDto = {
  workspaceId: "WS-1", userId: "USR-1", email: "owner@example.com", name: "Owner",
  role: "owner", kind: "human", status: "active",
}

const MEMBERS: readonly MemberDto[] = [
  OWNER,
  { workspaceId: "WS-1", userId: "USR-2", email: "admin@example.com", name: "Admin", role: "admin", kind: "human", status: "active" },
  { workspaceId: "WS-1", userId: "USR-3", email: "lead@example.com", name: "Lead", role: "member", kind: "human", status: "active" },
  { workspaceId: "WS-1", userId: "USR-4", email: "member@example.com", name: "Member", role: "member", kind: "human", status: "active" },
  { workspaceId: "WS-1", userId: "USR-5", email: "viewer@example.com", name: "Viewer", role: "viewer", kind: "human", status: "active" },
  { workspaceId: "WS-1", userId: "USR-6", email: "agent@agents.matter.local", name: "Agent", role: "member", kind: "agent", status: "active" },
]

/** Clone a team DTO so tests never share roster arrays. */
function cloneTeam(team: TeamDto): TeamDto {
  return { ...team, members: team.members.map(member => ({ ...member })) }
}

/** Build one seeded team. */
function seedTeam(overrides: Partial<TeamDto> = {}): TeamDto {
  return {
    id: "TEAM-1",
    workspaceId: "WS-1",
    name: "平台组",
    slug: "platform",
    visibility: "workspace",
    createdBy: "USR-1",
    createdAt: 1,
    updatedAt: 1,
    members: [
      { memberId: "USR-3", role: "lead", addedBy: "USR-1", addedAt: 1 },
      { memberId: "USR-4", role: "member", addedBy: "USR-1", addedAt: 1 },
    ],
    ...overrides,
  }
}

/** Mutable fake team source with a small in-memory backend. */
function teamFixture(options: { readonly me?: WhoAmIDto; readonly initial?: readonly TeamDto[] } = {}) {
  const me = options.me ?? OWNER
  const teams: TeamDto[] = (options.initial ?? [
    seedTeam(),
    seedTeam({
      id: "TEAM-2",
      name: "机密小组",
      slug: "secret",
      visibility: "private",
      members: [{ memberId: "USR-1", role: "lead", addedBy: "USR-1", addedAt: 1 }],
    }),
  ]).map(cloneTeam)
  let nextTeam = 3
  const failures = new Map<string, Error>()
  const calls = {
    createTeam: [] as unknown[],
    updateTeam: [] as unknown[],
    setTeamMembers: [] as unknown[],
    archiveTeam: [] as string[],
    unarchiveTeam: [] as string[],
  }
  const failOnce = (method: string, error: Error): void => { failures.set(method, error) }
  const takeFailure = (method: string): Error | undefined => {
    const error = failures.get(method)
    if (error !== undefined) failures.delete(method)
    return error
  }
  const source: MatterIssueSource = {
    ...createSampleIssueSource(),
    listMembers: vi.fn(() => Promise.resolve(MEMBERS.map(member => ({ ...member })))),
    whoami: vi.fn(() => Promise.resolve({ ...me })),
    listTeams: vi.fn((listOptions?: TeamListOptions) => Promise.resolve(
      teams
        .filter(team => listOptions?.includeArchived === true || team.archivedAt === undefined)
        .map(cloneTeam),
    )),
    getTeam: vi.fn((teamId: string) => {
      const team = teams.find(entry => entry.id === teamId)
      return team === undefined ? Promise.reject(errorWith("team/not-found")) : Promise.resolve(cloneTeam(team))
    }),
    createTeam: vi.fn((request) => {
      calls.createTeam.push(request)
      const failure = takeFailure("createTeam")
      if (failure !== undefined) return Promise.reject(failure)
      const roster = new Map<string, string>()
      for (const member of request.members ?? []) roster.set(member.memberId, member.role)
      roster.set(me.userId, "lead")
      const at = Date.now()
      const team: TeamDto = {
        id: `TEAM-${String(nextTeam++)}`,
        workspaceId: "WS-1",
        name: request.name.trim(),
        slug: request.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "team",
        visibility: request.visibility ?? "workspace",
        createdBy: me.userId,
        createdAt: at,
        updatedAt: at,
        members: [...roster.entries()].map(([memberId, role]) => ({
          memberId, role, addedBy: me.userId, addedAt: at,
        })),
      }
      teams.push(team)
      return Promise.resolve(cloneTeam(team))
    }),
    updateTeam: vi.fn((request: UpdateTeamRequest) => {
      calls.updateTeam.push(request)
      const failure = takeFailure("updateTeam")
      if (failure !== undefined) return Promise.reject(failure)
      const index = teams.findIndex(entry => entry.id === request.teamId)
      if (index < 0) return Promise.reject(errorWith("team/not-found"))
      const current = teams[index]!
      if (current.archivedAt !== undefined) return Promise.reject(errorWith("team/conflict"))
      const updated: TeamDto = {
        ...current,
        name: request.patch.name ?? current.name,
        visibility: request.patch.visibility ?? current.visibility,
        slug: request.patch.slug ?? current.slug,
        updatedAt: current.updatedAt + 1,
        members: current.members.map(member => ({ ...member })),
      }
      teams[index] = updated
      return Promise.resolve(cloneTeam(updated))
    }),
    setTeamMembers: vi.fn((request: SetTeamMembersRequest) => {
      calls.setTeamMembers.push(request)
      const failure = takeFailure("setTeamMembers")
      if (failure !== undefined) return Promise.reject(failure)
      const index = teams.findIndex(entry => entry.id === request.teamId)
      if (index < 0) return Promise.reject(errorWith("team/not-found"))
      const current = teams[index]!
      if (current.archivedAt !== undefined) return Promise.reject(errorWith("team/conflict"))
      const updated: TeamDto = {
        ...current,
        updatedAt: current.updatedAt + 1,
        members: request.members.map(member => ({
          memberId: member.memberId, role: member.role, addedBy: me.userId, addedAt: current.updatedAt + 1,
        })),
      }
      teams[index] = updated
      return Promise.resolve(cloneTeam(updated))
    }),
    archiveTeam: vi.fn((teamId: string) => {
      calls.archiveTeam.push(teamId)
      const index = teams.findIndex(entry => entry.id === teamId)
      if (index < 0) return Promise.reject(errorWith("team/not-found"))
      const updated: TeamDto = { ...teams[index]!, archivedAt: 100, members: teams[index]!.members.map(member => ({ ...member })) }
      teams[index] = updated
      return Promise.resolve(cloneTeam(updated))
    }),
    unarchiveTeam: vi.fn((teamId: string) => {
      calls.unarchiveTeam.push(teamId)
      const failure = takeFailure("unarchiveTeam")
      if (failure !== undefined) return Promise.reject(failure)
      const index = teams.findIndex(entry => entry.id === teamId)
      if (index < 0) return Promise.reject(errorWith("team/not-found"))
      const { archivedAt: _archivedAt, ...rest } = teams[index]!
      const updated: TeamDto = { ...rest, members: rest.members.map(member => ({ ...member })) }
      teams[index] = updated
      return Promise.resolve(cloneTeam(updated))
    }),
  }
  return { source, teams, calls, failOnce, me }
}

describe("TeamsSection", () => {
  it("renders loading, then lists name, visibility, lead and member count", async () => {
    let resolve!: (teams: readonly TeamDto[]) => void
    const fixture = teamFixture()
    const source: MatterIssueSource = {
      ...fixture.source,
      listTeams: vi.fn(() => new Promise<readonly TeamDto[]>((done) => { resolve = done })),
    }
    await act(async () => { root.render(<TeamsSection source={source} t={t} />) })
    expect(container.querySelector("[data-team-loading]")).toBeTruthy()
    expect(container.querySelector('[data-team-loading]')?.getAttribute("aria-label")).toBe(t("teamsLoading"))
    await act(async () => {
      resolve([seedTeam()])
      await Promise.resolve()
    })
    await flush()

    const row = container.querySelector('[data-team-row="TEAM-1"]')
    expect(row?.textContent).toContain("平台组")
    expect(row?.querySelector('[data-team-visibility="workspace"]')?.textContent).toContain("全员可见")
    expect(row?.querySelector("[data-team-leads]")?.textContent).toBe("负责人：Lead")
    expect(row?.querySelector("[data-team-member-count]")?.textContent).toBe("2 名成员")
  })

  it("shows empty, error with retry, and unavailable states", async () => {
    const empty = teamFixture({ initial: [] })
    await act(async () => { root.render(<TeamsSection source={empty.source} t={t} />) })
    await flush()
    expect(container.querySelector('[data-matter-empty="teams"]')?.textContent).toContain("还没有可见的团队")
    expect(container.querySelector("[data-team-create]")?.hasAttribute("disabled")).toBe(false)

    let attempts = 0
    const retryFixture = teamFixture({ initial: [seedTeam()] })
    const flaky: MatterIssueSource = {
      ...retryFixture.source,
      listTeams: vi.fn(() => {
        attempts += 1
        return attempts === 1 ? Promise.reject(new Error("团队服务不可用")) : retryFixture.source.listTeams!({ includeArchived: true })
      }),
    }
    await act(async () => { root.render(<TeamsSection source={flaky} t={t} />) })
    await flush()
    expect(container.querySelector("[data-teams-error]")?.textContent).toContain("团队服务不可用")
    await click(buttonWith("重试", container))
    await flush()
    expect(attempts).toBe(2)
    expect(container.querySelector('[data-team-row="TEAM-1"]')).toBeTruthy()

    await act(async () => { root.render(<TeamsSection source={createSampleIssueSource()} t={t} />) })
    await flush()
    expect(container.querySelector('[data-matter-empty="teams"]')?.textContent).toContain("团队管理未连接")
  })

  it("creates a team with visibility, members and an idempotent request id", async () => {
    const fixture = teamFixture()
    fixture.failOnce("createTeam", errorWith("team/invalid-request"))
    const onOpenTeam = vi.fn()
    await act(async () => { root.render(<TeamsSection source={fixture.source} t={t} onOpenTeam={onOpenTeam} />) })
    await flush()

    await click(container.querySelector("[data-team-create]"))
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')
    expect(dialog).toBeTruthy()
    expect(dialog?.querySelector('[data-team-roster-row="USR-1"]')?.textContent).toContain("创建者")
    expect(dialog?.querySelector<HTMLSelectElement>('[data-team-roster-row="USR-1"] select')?.disabled).toBe(true)

    await type(inputByLabel("团队名称", dialog ?? document), "  客户端组  ")
    await type(selectByLabel("可见性", dialog ?? document), "private")
    const addSelect = selectByLabel("添加成员", dialog ?? document)
    await type(addSelect, "USR-6")
    await click(buttonWith("添加", dialog ?? document))
    const agentRow = dialog?.querySelector('[data-team-roster-row="USR-6"]')
    expect(agentRow?.querySelector('[data-team-agent-badge="true"]')?.textContent).toContain("Agent")
    await type(agentRow?.querySelector("select") ?? null, "lead")

    await click(buttonWith("创建团队", dialog ?? document))
    await flush()
    expect(fixture.calls.createTeam).toHaveLength(1)
    const firstRequest = fixture.calls.createTeam[0] as {
      readonly requestId: string
      readonly name: string
      readonly visibility: string
      readonly members: readonly { readonly memberId: string; readonly role: string }[]
    }
    expect(firstRequest).toMatchObject({
      name: "客户端组",
      visibility: "private",
      members: [
        { memberId: "USR-1", role: "lead" },
        { memberId: "USR-6", role: "lead" },
      ],
    })
    expect(dialog?.querySelector('[role="alert"]')?.textContent).toContain(t("teamErrorInvalid"))

    await click(buttonWith("创建团队", dialog ?? document))
    await flush()
    expect(fixture.calls.createTeam).toHaveLength(2)
    const secondRequest = fixture.calls.createTeam[1] as { readonly requestId: string }
    expect(secondRequest.requestId).toBe(firstRequest.requestId)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(onOpenTeam).toHaveBeenCalledWith(expect.objectContaining({
      id: "TEAM-3", name: "客户端组", visibility: "private",
    }))
  })

  it("keeps create visible but disabled with a reason for non-owner roles and narrow token scopes", async () => {
    for (const member of [
      { ...MEMBERS[3]!, role: "member" } as WhoAmIDto,
      { ...MEMBERS[4]!, role: "viewer" } as WhoAmIDto,
      { ...OWNER, scopes: ["resource.view"] } as WhoAmIDto,
    ]) {
      const fixture = teamFixture({ me: member })
      await act(async () => { root.render(<TeamsSection source={fixture.source} t={t} />) })
      await flush()
      const button = container.querySelector<HTMLButtonElement>("[data-team-create]")
      expect(button?.disabled).toBe(true)
      expect(container.querySelector("[data-team-create-forbidden]")?.textContent).toContain(
        member.scopes !== undefined ? t("teamCreateForbidden") : t("teamCreateForbidden"))
      expect(document.querySelector('[role="dialog"]')).toBeNull()
    }
  })
})

describe("TeamDetailView", () => {
  it("edits name and visibility, validates the lead before saving, and saves the whole roster", async () => {
    const fixture = teamFixture()
    await act(async () => { root.render(<TeamDetailView source={fixture.source} t={t} teamId="TEAM-1" />) })
    await flush()

    await type(inputByLabel("团队名称"), "平台核心")
    await type(selectByLabel("可见性"), "private")
    expect(inputByLabel("团队名称")?.value).toBe("平台核心")
    await click(container.querySelector("[data-team-save-meta]"))
    await flush()
    expect(fixture.calls.updateTeam).toEqual([
      { teamId: "TEAM-1", patch: { name: "平台核心", visibility: "private" } },
    ])
    expect(container.querySelector('[data-team-notice="success"]')?.textContent).toBe("基本信息已保存")

    // Remove every lead: validation blocks setTeamMembers and shows the error.
    await type(selectByLabel("修改 Lead 的团队角色"), "member")
    expect(container.querySelector("[data-team-roster-error]")?.textContent).toContain("至少保留一名负责人")
    await click(container.querySelector("[data-team-save-roster]"))
    await flush()
    expect(fixture.calls.setTeamMembers).toHaveLength(0)
    expect(container.querySelector('[data-team-notice="error"]')?.textContent).toContain("至少保留一名负责人")

    // Add an Agent member as lead and save the complete replacement roster.
    await type(selectByLabel("添加成员"), "USR-6")
    await click(container.querySelector("[data-team-add-member]"))
    await flush()
    expect(container.querySelector('[data-team-roster-row="USR-6"]')).toBeTruthy()
    await type(container.querySelector<HTMLSelectElement>('[data-team-roster-row="USR-6"] select'), "lead")
    await click(container.querySelector("[data-team-save-roster]"))
    await flush()
    expect(fixture.calls.setTeamMembers).toEqual([
      {
        teamId: "TEAM-1",
        members: [
          { memberId: "USR-3", role: "member" },
          { memberId: "USR-4", role: "member" },
          { memberId: "USR-6", role: "lead" },
        ],
      },
    ])
    expect(container.querySelector('[data-team-notice="success"]')?.textContent).toBe("成员名册已保存")
  })

  it("keeps the roster draft and shows the backend rejection when setMembers fails", async () => {
    const fixture = teamFixture()
    fixture.failOnce("setTeamMembers", errorWith("team/forbidden", "internal"))
    await act(async () => { root.render(<TeamDetailView source={fixture.source} t={t} teamId="TEAM-1" />) })
    await flush()

    await type(selectByLabel("修改 Member 的团队角色"), "lead")
    await click(buttonWith("移除", container.querySelector('[data-team-roster-row="USR-3"]') ?? undefined))
    await click(container.querySelector("[data-team-save-roster]"))
    await flush()
    expect(fixture.calls.setTeamMembers).toHaveLength(1)
    expect(container.querySelector('[data-team-notice="error"]')?.textContent).toBe(t("teamErrorForbidden"))
    expect(container.querySelector<HTMLSelectElement>('[data-team-roster-row="USR-4"] select')?.value).toBe("lead")
    expect(container.querySelector('[data-team-roster-row="USR-3"]')).toBeNull()
  })

  it("disables management for plain members and shows a read-only reason", async () => {
    const fixture = teamFixture({ me: { ...MEMBERS[3]!, role: "member" } as WhoAmIDto })
    await act(async () => { root.render(<TeamDetailView source={fixture.source} t={t} teamId="TEAM-1" />) })
    await flush()
    expect(container.querySelector("[data-team-readonly-notice]")?.textContent).toBe("只有团队负责人或工作区所有者/管理员可以编辑这个团队")
    expect(inputByLabel("团队名称")?.disabled).toBe(true)
    expect(selectByLabel("可见性")?.disabled).toBe(true)
    expect(container.querySelector<HTMLButtonElement>("[data-team-save-meta]")?.disabled).toBe(true)
    expect(container.querySelector<HTMLButtonElement>("[data-team-save-roster]")?.disabled).toBe(true)
    expect(container.querySelector<HTMLButtonElement>("[data-team-archive]")?.disabled).toBe(true)
    expect(container.querySelector("[data-team-archive-hint]")?.textContent).toBe("只有工作区所有者或管理员可以归档或恢复团队")
  })

  it("lets a team lead edit metadata and roster but keeps archive disabled", async () => {
    const fixture = teamFixture({ me: { ...MEMBERS[2]!, role: "member" } as WhoAmIDto })
    await act(async () => { root.render(<TeamDetailView source={fixture.source} t={t} teamId="TEAM-1" />) })
    await flush()
    expect(container.querySelector("[data-team-readonly-notice]")).toBeNull()
    expect(inputByLabel("团队名称")?.disabled).toBe(false)
    expect(container.querySelector<HTMLButtonElement>("[data-team-save-meta]")?.disabled).toBe(false)
    expect(container.querySelector<HTMLButtonElement>("[data-team-save-roster]")?.disabled).toBe(false)
    expect(container.querySelector<HTMLButtonElement>("[data-team-archive]")?.disabled).toBe(true)
    expect(container.querySelector("[data-team-archive-hint]")?.textContent).toBe("只有工作区所有者或管理员可以归档或恢复团队")
  })

  it("archives and restores a team for owner/admin", async () => {
    const fixture = teamFixture()
    await act(async () => { root.render(<TeamDetailView source={fixture.source} t={t} teamId="TEAM-1" />) })
    await flush()
    const archive = container.querySelector<HTMLButtonElement>("[data-team-archive]")
    expect(archive?.disabled).toBe(false)
    await click(archive)
    await flush()
    expect(fixture.calls.archiveTeam).toEqual(["TEAM-1"])
    expect(container.querySelector('[data-team-archived-notice]')?.textContent).toBe("团队已归档，恢复后才能编辑")
    expect(inputByLabel("团队名称")?.disabled).toBe(true)
    expect(container.querySelector('[data-team-status="archived"]')?.textContent).toBe("已归档")
    expect(buttonWith("恢复团队", container)).toBeTruthy()
    await click(container.querySelector("[data-team-archive]"))
    await flush()
    expect(fixture.calls.unarchiveTeam).toEqual(["TEAM-1"])
    expect(container.querySelector("[data-team-archived-notice]")).toBeNull()
    expect(inputByLabel("团队名称")?.disabled).toBe(false)
    expect(container.querySelector('[data-team-status="active"]')?.textContent).toBe("进行中")
  })

  it("shows a load error with retry for an invisible team", async () => {
    const fixture = teamFixture({ initial: [] })
    await act(async () => { root.render(<TeamDetailView source={fixture.source} t={t} teamId="TEAM-404" />) })
    await flush()
    expect(container.querySelector('[data-team-detail-state="error"]')?.textContent).toContain(t("teamErrorNotFound"))
    await click(buttonWith("重试", container))
    await flush()
    expect(fixture.source.getTeam).toHaveBeenCalledTimes(2)
  })
})

describe("MatterCentralPage teams", () => {
  it("opens a team detail in the central pane and returns to the list", async () => {
    const fixture = teamFixture()
    await act(async () => {
      root.render(<MatterCentralPage domain="teams" source={fixture.source} sourceKind="remote" t={t} />)
    })
    await flush()
    expect(container.querySelector('[data-matter-page="teams"]')).toBeTruthy()
    expect(container.querySelector("[data-team-row]")).toBeTruthy()
    const rowButton = container.querySelector('[data-team-row="TEAM-1"] button')
    await click(rowButton)
    await flush()
    expect(container.querySelector('[data-matter-detail-view="open"]')).toBeTruthy()
    expect(container.querySelector('[data-matter-team-detail="TEAM-1"]')).toBeTruthy()
    expect(container.querySelector("[data-matter-detail-topbar]")?.textContent).toContain("平台组")
    expect(container.querySelector("[data-matter-workspace-pane]")?.className).toContain("pagePaneHidden")
    expect(window.location.search).toContain("team=TEAM-1")

    await click(container.querySelector("[data-matter-detail-topbar] nav button"))
    await flush()
    expect(container.querySelector("[data-matter-team-detail]")).toBeNull()
    expect(container.querySelector('[data-matter-list]')).toBeNull()
    expect(container.querySelector("[data-team-row]")).toBeTruthy()
    expect(window.location.search).not.toContain("team=")
  })

  it("opens a deep-linked team from ?team=", async () => {
    window.history.replaceState(null, "", "/?team=TEAM-2")
    const fixture = teamFixture()
    await act(async () => {
      root.render(<MatterCentralPage domain="teams" source={fixture.source} sourceKind="remote" t={t} />)
    })
    await flush()
    await flush()
    expect(container.querySelector('[data-matter-team-detail="TEAM-2"]')).toBeTruthy()
    expect(container.querySelector("[data-matter-detail-topbar]")?.textContent).toContain("机密小组")
  })
})
