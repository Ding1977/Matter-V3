// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { TOKEN_SCOPES } from "@matter/vocab"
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

function buttonWith(text: string, within?: ParentNode): HTMLButtonElement | undefined {
  return Array.from((within ?? document).querySelectorAll("button")).find(button => button.textContent?.includes(text))
}

function dialog(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[role="dialog"]')
}

async function render(source: ReturnType<typeof createMembersFixture>["source"]): Promise<void> {
  await act(async () => {
    root.render(<MembersSection source={source} t={t} />)
  })
  await flush()
}

describe("member status, credentials and admin detail inspection", () => {
  it("disables and enables an account through setAccountStatus with confirmation", async () => {
    const fake = createMembersFixture()
    await render(fake.source)
    await pointerClick(container.querySelector('[data-member-row="USR-3"] [data-member-menu]'))
    await pointerClick(buttonWith("停用", container.querySelector('[data-member-menu-list]') ?? undefined))
    expect(dialog()?.querySelector("[data-confirm-status]")).toBeTruthy()
    expect(fake.calls["setAccountStatus"]).toEqual([])
    await pointerClick(buttonWith("取消", dialog() ?? undefined))
    expect(fake.calls["setAccountStatus"]).toEqual([])

    await pointerClick(container.querySelector('[data-member-row="USR-3"] [data-member-menu]'))
    await pointerClick(buttonWith("停用", container.querySelector('[data-member-menu-list]') ?? undefined))
    await pointerClick(dialog()?.querySelector("[data-confirm-status]"))
    await flush()
    expect(fake.calls["setAccountStatus"]).toEqual([{ userId: "USR-3", status: "disabled" }])
    expect(container.querySelector('[data-member-row="USR-3"]')?.textContent).toContain("已停用")

    await pointerClick(container.querySelector('[data-member-row="USR-3"] [data-member-menu]'))
    await pointerClick(buttonWith("启用", container.querySelector('[data-member-menu-list]') ?? undefined))
    await pointerClick(dialog()?.querySelector("[data-confirm-status]"))
    await flush()
    expect(fake.calls["setAccountStatus"]).toEqual([
      { userId: "USR-3", status: "disabled" },
      { userId: "USR-3", status: "active" },
    ])
  })

  it("respects status permissions in the detail view and confirms from there", async () => {
    const fake = createMembersFixture()
    await render(fake.source)
    await pointerClick(container.querySelector('[data-member-row="USR-3"]'))
    expect(container.querySelector('[data-member-detail-section="access"] [data-member-detail-status-action]')).toBeTruthy()
    await pointerClick(container.querySelector('[data-member-detail-status-action]'))
    expect(dialog()?.querySelector("[data-confirm-status]")).toBeTruthy()
    await pointerClick(dialog()?.querySelector("[data-confirm-status]"))
    await flush()
    expect(fake.calls["setAccountStatus"]).toEqual([{ userId: "USR-3", status: "disabled" }])
    expect(container.querySelector('[data-member-detail-section="overview"]')?.textContent).toContain("已停用")

    await pointerClick(container.querySelector("[data-member-detail-back]"))
    const viewer = createMembersFixture({ me: { role: "viewer" } })
    await act(async () => { root.render(<MembersSection source={viewer.source} t={t} />) })
    await flush()
    await pointerClick(container.querySelector('[data-member-row="USR-3"]'))
    expect(container.querySelector('[data-member-detail-status-action]')?.getAttribute("disabled")).not.toBeNull()
    expect(container.querySelector('[data-member-detail-status-action]')?.getAttribute("title")).toBe(t("membersReadOnly"))
  })

  it("resends an Agent registration code from the access section", async () => {
    const fake = createMembersFixture({ agentRegistrationExpiresAt: 1_800_000_000_000 })
    await render(fake.source)
    await pointerClick(container.querySelector('[data-member-row="USR-2"]'))
    await pointerClick(container.querySelector('[data-member-detail-resend]'))
    await flush()
    expect(fake.calls["createAgentRegistrationCode"]).toEqual([
      expect.objectContaining({ channelId: "CHN-1", role: "member", channelRole: "worker" }),
    ])
    expect(dialog()?.querySelector('[data-member-secret="registration"]')?.textContent).toContain("register-code-secret")
    expect(dialog()?.textContent).toContain("2027-01-15")
  })

  it("disables resending when an Agent is not in any channel", async () => {
    const fake = createMembersFixture({ memberChannels: [] })
    await render(fake.source)
    await pointerClick(container.querySelector('[data-member-row="USR-2"]'))
    expect(container.querySelector('[data-member-detail-resend]')?.getAttribute("disabled")).not.toBeNull()
    expect(container.querySelector('[data-member-detail-section="access"]')?.textContent).toContain(
      t("membersAgentResendNoChannel"),
    )
    expect(container.querySelector('[data-member-detail-section="access"]')?.textContent).not.toContain(
      t("membersAgentChannelRoleHint"),
    )
  })

  it("shows admin token, session and external-identity details in the advanced fold", async () => {
    const fake = createMembersFixture({
      profileExtras: { "USR-3": { tokenCount: 1, sessionCount: 1 } },
      userTokens: {
        "USR-3": [{
          tokenId: "PAT-ADMIN-1", userId: "USR-3", name: "release", scopes: ["resource.view", "issue.write"], createdAt: 10,
        }],
      },
      userSessions: {
        "USR-3": [{ sessionId: "SES-ADMIN-1", userId: "USR-3", createdAt: 10, expiresAt: 9_999_999_999_999 }],
      },
    })
    await render(fake.source)
    await pointerClick(container.querySelector('[data-member-row="USR-3"]'))
    await pointerClick(container.querySelector("[data-member-detail-advanced-toggle]"))
    expect(container.querySelector('[data-member-detail-token-count="USR-3"]')?.textContent).toBe("1")
    expect(container.querySelector('[data-member-detail-session-count="USR-3"]')?.textContent).toBe("1")
    expect(container.querySelector('[data-member-detail-tokens-toggle]')).toBeTruthy()
    expect(container.querySelector('[data-member-detail-sessions-toggle]')).toBeTruthy()

    await pointerClick(container.querySelector('[data-member-detail-tokens-toggle]'))
    await pointerClick(container.querySelector('[data-member-detail-sessions-toggle]'))
    await flush()
    expect(fake.calls["listUserTokens"]).toEqual(["USR-3"])
    expect(fake.calls["listUserSessions"]).toEqual(["USR-3"])
    const tokenRow = container.querySelector('[data-member-detail-token-row="PAT-ADMIN-1"]')
    expect(tokenRow?.textContent).toContain("release")
    expect(tokenRow?.textContent).toContain("resource.view")
    expect(tokenRow?.textContent).toContain("issue.write")
    const sessionRow = container.querySelector('[data-member-detail-session-row="SES-ADMIN-1"]')
    expect(sessionRow?.textContent).toContain("SES-ADMIN-1")
  })

  it("uses own-token and own-session ports for self while offering controlled scope selection", async () => {
    const fake = createMembersFixture({
      tokens: [{ tokenId: "PAT-1", userId: "USR-1", name: "cli", scopes: ["resource.view"], createdAt: 1 }],
    })
    await render(fake.source)
    await pointerClick(container.querySelector("[data-members-developer-toggle]"))
    const scopeInputs = container.querySelectorAll("[data-token-scope]")
    expect(scopeInputs.length).toBe(TOKEN_SCOPES.length)
    expect(container.querySelector('[data-token-scopes-input]')).toBeTruthy()
    expect(container.querySelector('[data-token-scope="resource.view"]')).toBeTruthy()
    expect(container.querySelector('[data-token-scope="issue.write"]')).toBeTruthy()

    await pointerClick(container.querySelector('[data-member-row="USR-1"]'))
    await pointerClick(container.querySelector("[data-member-detail-advanced-toggle]"))
    expect(container.querySelector('[data-member-detail-tokens-toggle]')).toBeTruthy()
    await pointerClick(container.querySelector('[data-member-detail-tokens-toggle]'))
    await pointerClick(container.querySelector('[data-member-detail-sessions-toggle]'))
    await flush()
    expect(fake.calls["listUserTokens"]).toEqual([])
    expect(container.querySelector('[data-member-detail-token-row="PAT-1"]')?.textContent).toContain("cli")
    expect(fake.calls["listOwnSessions"]).toEqual(["self"])
    expect(fake.calls["listUserSessions"]).toEqual([])
  })

  it("hides admin detail buttons for non-admin readers", async () => {
    const fake = createMembersFixture({ me: { role: "viewer" } })
    await render(fake.source)
    await pointerClick(container.querySelector('[data-member-row="USR-3"]'))
    await pointerClick(container.querySelector("[data-member-detail-advanced-toggle]"))
    expect(container.querySelector('[data-member-detail-tokens-toggle]')).toBeNull()
    expect(container.querySelector('[data-member-detail-sessions-toggle]')).toBeNull()
    expect(makeMember({ userId: "USR-3", name: "Lin" }).userId).toBe("USR-3")
  })
})
