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

async function click(element: Element | null | undefined): Promise<void> {
  expect(element).toBeTruthy()
  await act(async () => {
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  })
  await flush()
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

async function selectValue(select: HTMLSelectElement | null | undefined, value: string): Promise<void> {
  expect(select).toBeTruthy()
  const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value")?.set
  await act(async () => {
    setter?.call(select, value)
    select?.dispatchEvent(new Event("change", { bubbles: true }))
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

function dialog(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[role="dialog"]')
}

async function render(source = createMembersFixture().source): Promise<void> {
  await act(async () => {
    root.render(<MembersSection source={source} t={t} />)
  })
  await flush()
}

async function remount(source: ReturnType<typeof createMembersFixture>["source"]): Promise<void> {
  await act(async () => {
    root.unmount()
  })
  root = createRoot(container)
  await render(source)
}

describe("MembersSection detail (P0)", () => {
  it("opens a full-page detail from a row with overview/permissions/access/advanced sections and returns with Escape", async () => {
    await render()
    await pointerClick(container.querySelector('[data-member-row="USR-2"]'))
    const detail = container.querySelector("[data-member-detail]")
    expect(detail?.getAttribute("data-member-detail-state")).toBe("ready")
    expect(container.querySelector("[data-member-detail-back]")).toBeTruthy()
    expect(detail?.textContent).toContain("成员 › Codex")
    for (const section of ["overview", "permissions", "access", "advanced"]) {
      expect(container.querySelector(`[data-member-detail-section="${section}"]`)).toBeTruthy()
    }
    expect(detail?.querySelector('[data-member-detail-section="overview"]')?.textContent).toContain("正常")
    expect(detail?.querySelector('[data-member-detail-section="permissions"]')?.textContent).toContain("正常使用工作区")

    await pressKey(document, "Escape")
    expect(container.querySelector("[data-member-detail]")).toBeNull()
    expect(container.querySelector('[data-member-row="USR-2"]')).toBeTruthy()
  })

  it("returns to the directory keeping the active category filter and search query", async () => {
    await render()
    await pointerClick(container.querySelector('[data-members-filter="agent"]'))
    await type(container.querySelector<HTMLInputElement>("[data-members-search]"), "Codex")
    await pointerClick(container.querySelector('[data-member-row="USR-2"]'))
    expect(container.querySelector("[data-member-detail]")).toBeTruthy()
    await pointerClick(container.querySelector("[data-member-detail-back]"))
    expect(container.querySelector('[data-members-filter="agent"]')?.getAttribute("aria-selected")).toBe("true")
    expect(container.querySelector<HTMLInputElement>("[data-members-search]")?.value).toBe("Codex")
    expect(container.querySelector('[data-member-row="USR-2"]')).toBeTruthy()
    expect(container.querySelector('[data-member-row="USR-1"]')).toBeNull()
  })

  it("changes a role through a dialog with guidance and supports cancelling", async () => {
    const fake = createMembersFixture()
    await render(fake.source)
    await pointerClick(container.querySelector('[data-member-row="USR-2"]'))
    await pointerClick(container.querySelector("[data-member-detail-change-role]"))
    const roleDialog = dialog()
    expect(roleDialog).toBeTruthy()
    expect(roleDialog?.textContent).toContain("管理成员、邀请与设置")
    expect(roleDialog?.textContent).toContain("管理组织与所有成员")

    // Cancel does not call the write port.
    await pointerClick(buttonWith("取消", roleDialog ?? undefined))
    expect(dialog()).toBeNull()
    expect(fake.calls["setMemberRole"]).toEqual([])

    await pointerClick(container.querySelector("[data-member-detail-change-role]"))
    const reopened = dialog()
    await selectValue(reopened?.querySelector<HTMLSelectElement>('select[aria-label="新角色"]'), "admin")
    await pointerClick(reopened?.querySelector("[data-confirm-role]"))
    await flush()
    expect(fake.calls["setMemberRole"]).toEqual([{ userId: "USR-2", role: "admin" }])
    expect(dialog()).toBeNull()
    expect(container.querySelector('[data-member-detail-section="permissions"]')?.textContent).toContain("管理员")
  })

  it("confirms member removal with a dialog explaining session and token revocation", async () => {
    const fake = createMembersFixture()
    await render(fake.source)
    await pointerClick(container.querySelector('[data-member-row="USR-2"]'))
    await pointerClick(container.querySelector("[data-member-detail-remove]"))
    const removeDialog = dialog()
    expect(removeDialog?.textContent).toContain("撤销其全部会话与个人令牌")
    await pointerClick(buttonWith("取消", removeDialog ?? undefined))
    expect(dialog()).toBeNull()
    expect(fake.calls["removeMember"]).toEqual([])
    expect(container.querySelector("[data-member-detail]")).toBeTruthy()

    await pointerClick(container.querySelector("[data-member-detail-remove]"))
    await pointerClick(dialog()?.querySelector("[data-confirm-remove]"))
    await flush()
    expect(fake.calls["removeMember"]).toEqual(["USR-2"])
    expect(dialog()).toBeNull()
    expect(container.querySelector("[data-member-detail]")).toBeNull()
    expect(container.querySelector('[data-member-row="USR-2"]')).toBeNull()
  })

  it("edits the organization in a dialog with a read-only slug row and copy button", async () => {
    const fake = createMembersFixture()
    await render(fake.source)
    await pointerClick(container.querySelector("[data-org-edit]"))
    const orgDialog = dialog()
    const slug = orgDialog?.querySelector("[data-org-slug]")
    expect(slug?.getAttribute("data-org-slug")).toBe("acme")
    expect(slug?.textContent).toBe("acme")
    expect(orgDialog?.textContent).toContain("组织地址")
    expect(orgDialog?.textContent).toContain("组织地址不可修改")
    expect(orgDialog?.querySelector('[aria-label="复制"]')).toBeTruthy()

    await type(orgDialog?.querySelector<HTMLInputElement>('input[aria-label="组织名称"]'), "Acme Two")
    await click(buttonWith("保存组织信息", orgDialog ?? undefined))
    expect(fake.calls["updateWorkspace"]).toEqual([{ name: "Acme Two", description: "Delivery" }])
    expect(dialog()).toBeNull()
    expect(container.querySelector('[data-org-settings="WS-1"]')?.textContent).toContain("Acme Two")
  })

  it("folds the developer section with aria-expanded and aria-controls", async () => {
    await render()
    const toggle = container.querySelector("[data-members-developer-toggle]")
    expect(toggle?.getAttribute("aria-expanded")).toBe("false")
    const controls = toggle?.getAttribute("aria-controls")
    expect(controls).toBeTruthy()
    const panel = document.getElementById(controls ?? "")
    expect(panel).toBeTruthy()
    expect(panel?.hasAttribute("hidden")).toBe(true)
    await pointerClick(toggle)
    expect(toggle?.getAttribute("aria-expanded")).toBe("true")
    expect(panel?.hasAttribute("hidden")).toBe(false)
    expect(container.querySelector('[data-token-row="PAT-1"]')?.textContent).toContain("cli")
    await pointerClick(toggle)
    expect(toggle?.getAttribute("aria-expanded")).toBe("false")
  })

  it("shows Agent worker presence, runtime and channel participation in the detail access section", async () => {
    await render()
    await pointerClick(container.querySelector('[data-member-row="USR-2"]'))
    const access = container.querySelector('[data-member-detail-section="access"]')
    expect(access?.querySelector('[data-worker-status="online"]')?.textContent).toContain("Worker 在线")
    expect(access?.querySelector("[data-member-detail-runtime]")?.textContent).toBe("codex")
    const channels = access?.querySelector('[data-member-detail-channels="USR-2"]')
    expect(channels?.textContent).toContain("#Build")
    expect(channels?.textContent).toContain("执行任务")
    expect(access?.textContent).toContain("最近心跳")

    const advanced = container.querySelector('[data-member-detail-section="advanced"]')
    const advancedToggle = advanced?.querySelector("[data-member-detail-advanced-toggle]")
    expect(advancedToggle?.getAttribute("aria-expanded")).toBe("false")
    await pointerClick(advancedToggle)
    expect(advancedToggle?.getAttribute("aria-expanded")).toBe("true")
    expect(advanced?.querySelector('[data-member-detail-user-id="USR-2"]')?.textContent).toBe("USR-2")
    expect(advanced?.textContent).toContain("agent@example.com")
  })

  it("degrades management actions for narrowed token scopes and missing write ports", async () => {
    const narrow = createMembersFixture({ me: { scopes: ["resource.view"] } })
    await render(narrow.source)
    await pointerClick(container.querySelector('[data-member-row="USR-2"]'))
    const changeRole = container.querySelector<HTMLButtonElement>("[data-member-detail-change-role]")
    expect(changeRole?.disabled).toBe(true)
    expect(container.querySelector('[data-member-detail-section="permissions"]')?.textContent).toContain("当前凭据没有执行此操作的权限")

    const readOnly = createMembersFixture({ readOnlyPorts: true })
    await remount(readOnly.source)
    expect(container.querySelector<HTMLButtonElement>("[data-org-edit]")?.disabled).toBe(true)
    expect(container.querySelector("[data-add-member-menu]")?.hasAttribute("disabled")).toBe(true)
    await pointerClick(container.querySelector('[data-member-row="USR-2"]'))
    expect(container.querySelector("[data-member-detail-remove]")).toBeNull()
    expect(container.querySelector<HTMLButtonElement>("[data-member-detail-change-role]")?.disabled).toBe(true)

    const member = makeMember({ userId: "USR-4", name: "Mia", role: "member", email: "mia@example.com" })
    const viewerSession = createMembersFixture({
      me: { userId: "USR-4", name: "Mia", email: "mia@example.com", role: "member" },
      members: [
        makeMember({ userId: "USR-1", name: "Owner", role: "owner", email: "owner@example.com" }),
        makeMember({ userId: "USR-2", name: "Codex", kind: "agent", email: "agent@example.com" }),
        member,
      ],
    })
    await remount(viewerSession.source)
    // Owner email is masked for a regular member.
    await pointerClick(container.querySelector('[data-member-row="USR-1"]'))
    expect(container.querySelector('[data-member-detail-section="overview"]')?.textContent).not.toContain("owner@example.com")
    expect(container.querySelector('[data-member-detail-section="overview"]')?.textContent).toContain("o***@example.com")
    expect(container.querySelector<HTMLButtonElement>("[data-member-detail-change-role]")?.disabled).toBe(true)
  })
})
