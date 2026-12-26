// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createTranslator } from "../src/client/locale.ts"
import { MembersSection } from "../src/client/views/MembersSection.tsx"
import { installDomShims } from "./dom-env.ts"
import { createMembersFixture, makeMember } from "./members-fixture.ts"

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
    for (let index = 0; index < 12; index += 1) await Promise.resolve()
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

async function render(source = createMembersFixture().source): Promise<void> {
  await act(async () => {
    root.render(<MembersSection source={source} t={t} />)
  })
  await flush()
}

const NOW = Date.now()
const JOINED_AT = new Date(2026, 0, 15, 12, 0, 0).getTime()
const LAST_ACTIVE_AT = NOW - 5 * 60_000

function directoryOptions() {
  return {
    joinedAt: { "USR-2": JOINED_AT },
    lastActiveAt: { "USR-2": LAST_ACTIVE_AT },
    activity: {
      "USR-2": [
        { seq: 3, event: "member/role-changed", actorId: "USR-1", at: NOW - 60_000 },
        { seq: 2, event: "token/issued", actorId: "USR-2", at: NOW - 2 * 60_000 },
        { seq: 1, event: "custom/unknown-event", actorId: "USR-404", at: NOW - 3 * 60_000 },
      ],
    },
    profileExtras: {
      "USR-2": {
        tokenCount: 2,
        sessionCount: 1,
        externalIdentities: [{ memberId: "USR-2", provider: "github", externalId: "gh-1", login: "codex" }],
      },
    },
  } as const
}

describe("MembersSection aggregated directory and profile (P1)", () => {
  it("shows lastActiveAt / joinedAt in the directory and detail with localized safe activity", async () => {
    const fake = createMembersFixture(directoryOptions())
    await render(fake.source)
    expect(container.querySelector('[data-member-row="USR-2"] [data-member-last-active="USR-2"]')?.textContent).toBe("5 分钟前")

    await pointerClick(container.querySelector('[data-member-row="USR-2"]'))
    const detail = container.querySelector("[data-member-detail]")
    expect(detail?.getAttribute("data-member-detail-state")).toBe("ready")
    expect(container.querySelector("[data-member-detail-joined-at=\"USR-2\"]")?.textContent).toBe("2026-01-15")
    expect(container.querySelector("[data-member-detail-last-active=\"USR-2\"]")?.textContent).toBe("5 分钟前")

    const sections = Array.from(container.querySelectorAll("[data-member-detail-section]"))
      .map(node => node.getAttribute("data-member-detail-section"))
    expect(sections).toEqual(["overview", "permissions", "access", "activity", "advanced"])

    const activity = container.querySelector('[data-member-detail-section="activity"]')
    const items = activity?.querySelectorAll("[data-member-activity-item]") ?? []
    expect(items).toHaveLength(3)
    expect(items[0]?.textContent).toContain("Owner")
    expect(items[0]?.textContent).toContain("修改了工作区角色")
    expect(items[1]?.textContent).toContain("Codex")
    expect(items[1]?.textContent).toContain("签发了个人令牌")
    expect(items[2]?.textContent).toContain("USR-404")
    expect(items[2]?.textContent).toContain("更新了账号信息")
    expect(activity?.textContent).not.toContain("payload")

    const advanced = container.querySelector('[data-member-detail-section="advanced"]')
    await pointerClick(advanced?.querySelector("[data-member-detail-advanced-toggle]"))
    expect(advanced?.textContent).toContain("agent@example.com")
    expect(advanced?.querySelector('[data-member-detail-token-count="USR-2"]')?.textContent).toBe("2")
    expect(advanced?.querySelector('[data-member-detail-session-count="USR-2"]')?.textContent).toBe("1")
    expect(advanced?.querySelector('[data-member-detail-external-identities="USR-2"]')?.textContent)
      .toContain("github:gh-1 (codex)")
  })

  it("hides restricted profile fields from callers without the matching permission", async () => {
    const viewer = makeMember({ userId: "USR-4", name: "Mia", role: "viewer", email: "mia@example.com" })
    const fake = createMembersFixture({
      me: { userId: "USR-4", name: "Mia", email: "mia@example.com", role: "viewer" },
      members: [
        makeMember({ userId: "USR-1", name: "Owner", role: "owner", email: "owner@example.com" }),
        makeMember({ userId: "USR-2", name: "Codex", kind: "agent", email: "agent@example.com" }),
        viewer,
      ],
      ...directoryOptions(),
    })
    await render(fake.source)
    await pointerClick(container.querySelector('[data-member-row="USR-2"]'))
    const overview = container.querySelector('[data-member-detail-section="overview"]')
    expect(overview?.querySelector('[data-member-detail-email-masked="USR-2"]')?.textContent).toBe("a***@example.com")
    expect(overview?.textContent).not.toContain("agent@example.com")

    const advanced = container.querySelector('[data-member-detail-section="advanced"]')
    await pointerClick(advanced?.querySelector("[data-member-detail-advanced-toggle]"))
    expect(advanced?.querySelector('[data-member-detail-email-masked="USR-2"]')?.textContent).toBe("a***@example.com")
    expect(advanced?.querySelector('[data-member-detail-token-count]')).toBeNull()
    expect(advanced?.querySelector('[data-member-detail-session-count]')).toBeNull()
    expect(advanced?.querySelector('[data-member-detail-external-identities]')).toBeNull()

    // Self still sees their own full profile fields.
    await pointerClick(container.querySelector("[data-member-detail-back]"))
    await pointerClick(container.querySelector('[data-member-row="USR-4"]'))
    const selfAdvanced = container.querySelector('[data-member-detail-section="advanced"]')
    await pointerClick(selfAdvanced?.querySelector("[data-member-detail-advanced-toggle]"))
    expect(selfAdvanced?.textContent).toContain("mia@example.com")
  })

  it("falls back to listMembers and listMemberChannels when the new ports are unavailable", async () => {
    const fake = createMembersFixture({ legacyDirectory: true, ...directoryOptions() })
    expect(fake.source.listMemberDirectory).toBeUndefined()
    expect(fake.source.getMemberProfile).toBeUndefined()
    await render(fake.source)
    expect(container.querySelector('[data-member-row="USR-2"]')).toBeTruthy()
    expect(container.querySelector('[data-member-last-active="USR-2"]')).toBeNull()

    await pointerClick(container.querySelector('[data-member-row="USR-2"]'))
    expect(container.querySelector("[data-member-detail]")?.getAttribute("data-member-detail-state")).toBe("ready")
    expect(container.querySelector('[data-member-detail-section="overview"]')?.textContent).toContain("Codex")
    expect(container.querySelector("[data-member-detail-joined-at]")).toBeNull()
    expect(container.querySelector("[data-member-detail-last-active]")).toBeNull()
    expect(container.querySelector('[data-member-detail-section="activity"] [data-member-activity-empty]')?.textContent)
      .toBe("暂无活动")
  })

  it("falls back to listMembers when listMemberDirectory fails", async () => {
    const fake = createMembersFixture({ rejectMemberDirectory: true })
    await render(fake.source)
    expect(container.querySelector('[data-member-row="USR-2"]')).toBeTruthy()
    await pointerClick(container.querySelector('[data-member-row="USR-2"]'))
    expect(container.querySelector("[data-member-detail]")?.getAttribute("data-member-detail-state")).toBe("ready")
    expect(container.querySelector('[data-member-detail-section="overview"]')?.textContent).toContain("Codex")
  })
})
