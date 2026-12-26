// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createTranslator, en, zh } from "../src/client/locale.ts"
import { MembersSection } from "../src/client/views/MembersSection.tsx"
import { installDomShims } from "./dom-env.ts"
import { createMembersFixture } from "./members-fixture.ts"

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
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined })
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

function buttonWith(text: string, within?: ParentNode): HTMLButtonElement | undefined {
  return Array.from((within ?? document).querySelectorAll("button")).find(button => button.textContent?.includes(text))
}

function dialog(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[role="dialog"]')
}

async function openWizard(): Promise<void> {
  await pointerClick(container.querySelector("[data-add-member-menu]"))
  await pointerClick(buttonWith(t("membersAddAgent"), document.querySelector('[role="menu"]') ?? undefined))
  expect(dialog()?.querySelector("[data-agent-form]")).toBeTruthy()
  expect(dialog()?.querySelector('[data-agent-step="1"]')).toBeTruthy()
}

describe("Agent 4-step onboarding wizard", () => {
  it("walks forward and back without losing input, then registers directly with a one-time token", async () => {
    const writeText = vi.fn(() => Promise.resolve())
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } })
    const fake = createMembersFixture({ agentRegistrationExpiresAt: 1_800_000_000_000 })
    await act(async () => {
      root.render(<MembersSection source={fake.source} t={t} />)
    })
    await flush()
    await openWizard()

    // Step 1 requires a name before continuing.
    expect(buttonWith("下一步", dialog() ?? undefined)?.disabled).toBe(true)
    await type(dialog()?.querySelector<HTMLInputElement>('input[aria-label="Agent 名称"]'), "Linmo")
    expect(buttonWith("下一步", dialog() ?? undefined)?.disabled).toBe(false)
    await pointerClick(dialog()?.querySelector('button[aria-controls="matter-agent-advanced"]'))
    await type(dialog()?.querySelector<HTMLInputElement>('input[aria-label="Agent 邮箱（可选，留空自动生成）"]'), "linmo@agents.matter.local")
    await selectValue(dialog()?.querySelector<HTMLSelectElement>('select[aria-label="工作区角色"]'), "admin")
    await click(buttonWith("下一步", dialog() ?? undefined))

    // Step 2 requires an explicit channel choice.
    expect(dialog()?.querySelector('[data-agent-step="2"]')).toBeTruthy()
    expect(buttonWith("下一步", dialog() ?? undefined)?.disabled).toBe(true)
    await selectValue(dialog()?.querySelector<HTMLSelectElement>('select[aria-label="所属频道（你管理的频道）"]'), "CHN-1")
    await pointerClick(dialog()?.querySelector('input[name="matter-agent-channel-role"][value="observer"]'))
    await pointerClick(buttonWith("上一步", dialog() ?? undefined))
    expect(dialog()?.querySelector<HTMLInputElement>('input[aria-label="Agent 名称"]')?.value).toBe("Linmo")
    expect(dialog()?.querySelector<HTMLSelectElement>('select[aria-label="工作区角色"]')?.value).toBe("admin")
    await click(buttonWith("下一步", dialog() ?? undefined))
    expect(dialog()?.querySelector<HTMLSelectElement>('select[aria-label="所属频道（你管理的频道）"]')?.value).toBe("CHN-1")
    expect(dialog()?.querySelector<HTMLInputElement>('input[name="matter-agent-channel-role"][value="observer"]')?.checked).toBe(true)
    await click(buttonWith("下一步", dialog() ?? undefined))

    // Step 3 chooses the direct registration path only at submit time.
    expect(dialog()?.querySelector('[data-agent-step="3"]')).toBeTruthy()
    expect(fake.calls["registerAgent"]).toEqual([])
    expect(fake.calls["createAgentRegistrationCode"]).toEqual([])
    await pointerClick(dialog()?.querySelector('input[name="matter-agent-method"][value="direct"]'))
    await click(buttonWith("注册 Agent", dialog() ?? undefined))
    await flush()

    // Step 4 shows the one-time secret with copy and expires-at hint.
    expect(dialog()?.querySelector('[data-agent-step="4"]')).toBeTruthy()
    expect(fake.calls["registerAgent"]).toEqual([
      expect.objectContaining({
        name: "Linmo",
        email: "linmo@agents.matter.local",
        role: "admin",
        channelId: "CHN-1",
        channelRole: "observer",
      }),
    ])
    expect(fake.calls["createAgentRegistrationCode"]).toEqual([])
    expect(dialog()?.querySelector('[data-member-secret="agent"]')?.textContent).toContain("agent-secret-token")
    await pointerClick(buttonWith("复制", dialog() ?? undefined))
    expect(writeText).toHaveBeenCalledWith("agent-secret-token")
    expect(dialog()?.textContent).toContain("已复制")
    await pointerClick(buttonWith("完成", dialog() ?? undefined))
    expect(dialog()).toBeNull()
  })

  it("issues a one-time registration code on the recommended path with expiry", async () => {
    const writeText = vi.fn(() => Promise.resolve())
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } })
    const fake = createMembersFixture({ agentRegistrationExpiresAt: 1_800_000_000_000 })
    await act(async () => {
      root.render(<MembersSection source={fake.source} t={t} />)
    })
    await flush()
    await openWizard()

    await type(dialog()?.querySelector<HTMLInputElement>('input[aria-label="Agent 名称"]'), "Self-serve Agent")
    await click(buttonWith("下一步", dialog() ?? undefined))
    await selectValue(dialog()?.querySelector<HTMLSelectElement>('select[aria-label="所属频道（你管理的频道）"]'), "CHN-1")
    await click(buttonWith("下一步", dialog() ?? undefined))

    expect(dialog()?.querySelector<HTMLInputElement>('input[name="matter-agent-method"][value="code"]')?.checked).toBe(true)
    await click(buttonWith("生成注册码", dialog() ?? undefined))
    await flush()

    expect(dialog()?.querySelector('[data-agent-step="4"]')).toBeTruthy()
    expect(fake.calls["createAgentRegistrationCode"]).toEqual([
      expect.objectContaining({ channelId: "CHN-1", role: "member", channelRole: "worker" }),
    ])
    expect(fake.calls["registerAgent"]).toEqual([])
    expect(dialog()?.querySelector('[data-member-secret="registration"]')?.textContent).toContain("register-code-secret")
    expect(dialog()?.textContent).toContain("2027-01-15")
    await pointerClick(buttonWith("复制", dialog() ?? undefined))
    expect(writeText).toHaveBeenCalledWith("register-code-secret")
  })

  it("has paired zh/en copy for every wizard step", () => {
    for (const key of [
      "membersAgentStepCounter", "membersAgentStepWho", "membersAgentStepWhere",
      "membersAgentStepHow", "membersAgentStepDone", "membersAgentNext", "membersAgentBack",
      "membersAgentHowCode", "membersAgentHowDirect", "membersAgentExpiresAt",
    ]) {
      expect(zh[key]).toBeTruthy()
      expect(en[key]).toBeTruthy()
    }
  })
})
