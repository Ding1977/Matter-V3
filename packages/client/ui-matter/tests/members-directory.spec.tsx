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
    for (let index = 0; index < 6; index += 1) await Promise.resolve()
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
  await flush()
}

async function pressKey(target: EventTarget, key: string): Promise<void> {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }))
  })
  await flush()
}

function buttonWith(text: string, within: ParentNode = document): HTMLButtonElement | undefined {
  return Array.from(within.querySelectorAll("button")).find(button => button.textContent?.includes(text))
}

function rowIds(): readonly (string | null)[] {
  return Array.from(container.querySelectorAll("[data-member-row]")).map(row => row.getAttribute("data-member-row"))
}

async function render(source = createMembersFixture().source): Promise<void> {
  await act(async () => {
    root.render(<MembersSection source={source} t={t} />)
  })
  await flush()
}

describe("MembersSection directory (P0)", () => {
  it("filters by category segments with pre-search counts and hides the Bot segment without listBots", async () => {
    await render()
    const all = container.querySelector('[data-members-filter="all"]')
    expect(all?.textContent).toContain("全部 4")
    expect(all?.getAttribute("aria-selected")).toBe("true")
    expect(container.querySelector('[data-members-filter="human"]')?.textContent).toContain("成员 3")
    expect(container.querySelector('[data-members-filter="agent"]')?.textContent).toContain("Agent 1")
    expect(container.querySelector('[data-members-filter="bot"]')).toBeNull()
    expect(rowIds()).toHaveLength(4)

    await pointerClick(container.querySelector('[data-members-filter="human"]'))
    expect(container.querySelector('[data-members-filter="human"]')?.getAttribute("aria-selected")).toBe("true")
    expect(rowIds()).toEqual(["USR-1", "USR-3", "USR-4"])

    await pointerClick(container.querySelector('[data-members-filter="agent"]'))
    expect(rowIds()).toEqual(["USR-2"])

    await pointerClick(container.querySelector('[data-members-filter="all"]'))
    expect(rowIds()).toHaveLength(4)
  })

  it("shows the Bot segment and rows only when the source exposes listBots", async () => {
    const fake = createMembersFixture({
      listBots: () => Promise.resolve([{ id: "BOT-1", name: "研究助理", purpose: "帮我看 CI 失败" }]),
    })
    await render(fake.source)
    const botSegment = container.querySelector('[data-members-filter="bot"]')
    expect(botSegment?.textContent).toContain("Bot 1")
    expect(container.querySelector('[data-members-filter="all"]')?.textContent).toContain("全部 5")
    expect(container.querySelector('[data-bot-row="BOT-1"]')?.textContent).toContain("研究助理")
    expect(container.querySelector('[data-bot-row="BOT-1"] [data-bot-badge="true"]')).toBeTruthy()

    await pointerClick(botSegment)
    expect(rowIds()).toHaveLength(0)
    expect(container.querySelector('[data-bot-row="BOT-1"]')).toBeTruthy()

    // Bot purpose participates in search.
    await pointerClick(container.querySelector('[data-members-filter="all"]'))
    await type(container.querySelector<HTMLInputElement>("[data-members-search]"), "ci")
    expect(container.querySelector('[data-bot-row="BOT-1"]')).toBeTruthy()
    expect(rowIds()).toHaveLength(0)
  })

  it("orders self first, then humans and Agents", async () => {
    const fake = createMembersFixture({
      members: [
        makeMember({ userId: "USR-1", name: "Owner", role: "owner" }),
        makeMember({ userId: "USR-4", name: "Mia", role: "member" }),
        makeMember({ userId: "USR-3", name: "Lin", role: "admin", email: "lin@example.com" }),
        makeMember({ userId: "USR-2", name: "Codex", kind: "agent", email: "agent@example.com" }),
      ],
    })
    await render(fake.source)
    expect(rowIds()).toEqual(["USR-1", "USR-3", "USR-4", "USR-2"])
  })

  it("searches by name, role copy, channel and runtime, clears empty results and keeps queries across filters", async () => {
    await render()
    const search = (): HTMLInputElement | null => container.querySelector<HTMLInputElement>("[data-members-search]")
    expect(search()?.getAttribute("placeholder")).toBe("搜索成员、角色、频道、职责…")

    await type(search(), "LIN")
    expect(rowIds()).toEqual(["USR-3"])

    await type(search(), "build")
    expect(rowIds()).toEqual(["USR-2"])

    await type(search(), "codex")
    expect(rowIds()).toEqual(["USR-2"])

    await type(search(), "所有者")
    expect(rowIds()).toEqual(["USR-1"])

    await type(search(), "zzz")
    expect(container.querySelector("[data-members-empty]")?.textContent).toContain("没有符合条件的成员")
    await pointerClick(buttonWith("清除筛选", container.querySelector("[data-members-empty]") ?? undefined))
    expect(rowIds()).toHaveLength(4)
    expect(search()?.value).toBe("")

    // Filter switch keeps the query.
    await type(search(), "Owner")
    await pointerClick(container.querySelector('[data-members-filter="human"]'))
    expect(rowIds()).toEqual(["USR-1"])
    await pointerClick(container.querySelector('[data-members-filter="agent"]'))
    expect(rowIds()).toHaveLength(0)

    // `/` focuses search outside inputs; Escape clears it.
    await pointerClick(container.querySelector('[data-members-filter="all"]'))
    await pressKey(document.body, "/")
    expect(document.activeElement).toBe(search())
    await pressKey(search()!, "Escape")
    expect(search()?.value).toBe("")
    expect(rowIds()).toHaveLength(4)
  })

  it("hides management actions for read-only roles", async () => {
    const viewer = makeMember({ userId: "USR-4", name: "Mia", role: "viewer", email: "mia@example.com" })
    const fake = createMembersFixture({
      me: { userId: "USR-4", name: "Mia", email: "mia@example.com", role: "viewer" },
      members: [
        makeMember({ userId: "USR-1", name: "Owner", role: "owner", email: "owner@example.com" }),
        makeMember({ userId: "USR-2", name: "Codex", kind: "agent", email: "agent@example.com" }),
        viewer,
      ],
    })
    await render(fake.source)
    const addButton = container.querySelector<HTMLButtonElement>("[data-add-member-menu]")
    expect(addButton?.disabled).toBe(true)
    expect(addButton?.getAttribute("title")).toContain("只有所有者或管理员可以添加成员")
    expect(container.querySelector("[data-org-edit]")?.hasAttribute("disabled")).toBe(true)

    await pointerClick(container.querySelector('[data-member-menu="USR-2"]'))
    const menu = container.querySelector("[data-member-menu-list]")
    expect(menu?.textContent).toContain("查看详情")
    expect(menu?.textContent).not.toContain("修改角色")
    expect(menu?.textContent).not.toContain("移除")

    await pointerClick(container.querySelector('[data-member-row="USR-2"]'))
    expect(container.querySelector("[data-member-detail-change-role]")?.hasAttribute("disabled")).toBe(true)
    expect(container.querySelector("[data-member-detail-remove]")?.hasAttribute("disabled")).toBe(true)
  })

  it("degrades cleanly when listMemberChannels is rejected", async () => {
    const fake = createMembersFixture({ rejectMemberChannels: true })
    await render(fake.source)
    expect(container.querySelector("[data-member-channels]")).toBeNull()
    expect(container.querySelector('[data-member-row="USR-2"]')).toBeTruthy()

    await pointerClick(container.querySelector('[data-member-row="USR-2"]'))
    const access = container.querySelector('[data-member-detail-section="access"]')
    expect(access?.querySelector("[data-member-detail-channels-hidden]")?.textContent).toContain("当前凭据看不到频道信息")
  })

  it("folds pending invitations behind an aria-expanded toggle", async () => {
    await render()
    const toggle = container.querySelector("[data-members-invites] button[aria-controls]")
    const panel = container.querySelector("#members-invites-panel")
    expect(toggle?.getAttribute("aria-expanded")).toBe("false")
    expect(panel?.hasAttribute("hidden")).toBe(true)
    await pointerClick(toggle)
    expect(toggle?.getAttribute("aria-expanded")).toBe("true")
    expect(panel?.hasAttribute("hidden")).toBe(false)
    expect(container.querySelector('[data-invite-row="INV-1"]')?.textContent).toContain("new@example.com")
    expect(buttonWith("撤销邀请", container.querySelector('[data-invite-row="INV-1"]')!)).toBeTruthy()
  })
})
