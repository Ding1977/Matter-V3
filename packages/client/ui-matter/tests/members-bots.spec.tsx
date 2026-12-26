// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { BotDetailDto, BotSummaryDto } from "../src/client/contract/index.ts"
import { createTranslator } from "../src/client/locale.ts"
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
})

async function flush(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 12; index += 1) await Promise.resolve()
  })
}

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

async function render(source = createMembersFixture().source): Promise<void> {
  await act(async () => {
    root.render(<MembersSection source={source} t={t} />)
  })
  await flush()
}

const BOT: BotSummaryDto = {
  id: "BOT-1",
  name: "研究助理",
  purpose: "帮我看 CI 失败",
  agent: "researcher",
  model: "deepseek-chat",
  paused: false,
  lastActiveAt: Date.now() - 5 * 60_000,
  channelName: "Build",
  homeDir: "~/.dsh/bots/research",
  homeSessionId: "SES-HOME-1",
  whoCanAskCount: 2,
  skillsCount: 3,
}

const DETAIL: BotDetailDto = {
  ...BOT,
  agentPreset: "standard",
  launch: { model: "deepseek-chat", options: { reasoning: "high" } },
  permissionMode: "workspace-write",
  soulPreview: "你是团队的 CI 研究助理。",
  memoryTopicCount: 4,
  whoCanAsk: [{ kind: "user", name: "Owner" }, { kind: "member", name: "Lin" }],
  skills: [{ name: "ci-triage", source: "skills/" }],
  sharesCount: 1,
}

describe("MembersSection Bot projection (P3)", () => {
  it("shows Bot segment, row badges, menu and read-only detail sections from opt-in projection", async () => {
    const fake = createMembersFixture({ bots: [BOT], botDetails: { "BOT-1": DETAIL } })
    await render(fake.source)

    const botSegment = container.querySelector('[data-members-filter="bot"]')
    expect(botSegment?.textContent).toContain("Bot 1")
    expect(container.querySelector('[data-members-filter="all"]')?.textContent).toContain("全部 5")
    const row = container.querySelector('[data-bot-row="BOT-1"]')
    expect(row?.textContent).toContain("研究助理")
    expect(row?.textContent).toContain("帮我看 CI 失败")
    expect(row?.textContent).toContain("researcher")
    expect(row?.textContent).toContain("deepseek-chat")
    expect(row?.textContent).toContain("运行中")
    expect(row?.querySelector('[data-bot-badge="true"]')).toBeTruthy()
    expect(row?.textContent).toContain("5 分钟前")

    // Menu offers detail and settings without writing anything.
    await pointerClick(container.querySelector('[data-bot-menu="BOT-1"]'))
    const menu = container.querySelector('[data-bot-menu-list]')
    expect(menu?.textContent).toContain("查看详情")
    expect(menu?.textContent).toContain("打开 Bot 设置")
    await pointerClick(container.querySelector('[data-bot-menu-item="settings"]'))
    expect(container.querySelector('[data-bot-detail="BOT-1"]')).toBeTruthy()
    expect(container.querySelector('[data-bot-detail-state="ready"]')).toBeTruthy()
    expect(container.querySelector("[data-member-detail-back]")).toBeTruthy()
    expect(container.querySelector("[data-bot-detail-back]")).toBeTruthy()

    const overview = container.querySelector('[data-member-detail-section="overview"]')
    expect(overview?.textContent).toContain("研究助理")
    expect(overview?.textContent).toContain("帮我看 CI 失败")
    expect(overview?.querySelector('[data-bot-detail-purpose="BOT-1"]')).toBeTruthy()
    expect(overview?.querySelector('[data-bot-detail-status="BOT-1"]')?.textContent).toBe("运行中")
    expect(overview?.querySelector('[data-bot-detail-agent="BOT-1"]')?.textContent).toBe("researcher")
    expect(overview?.querySelector('[data-bot-detail-model="BOT-1"]')?.textContent).toBe("deepseek-chat")
    expect(overview?.querySelector('[data-bot-detail-last-active="BOT-1"]')?.textContent).toBe("5 分钟前")
    expect(overview?.querySelector('[data-bot-detail-channel="BOT-1"]')?.textContent).toBe("Build")
    expect(overview?.querySelector('[data-bot-detail-home-dir="BOT-1"]')?.textContent).toBe("~/.dsh/bots/research")
    expect(overview?.querySelector('[data-bot-detail-home-session="BOT-1"]')?.textContent).toBe("SES-HOME-1")
    expect(container.querySelector('[data-bot-detail-state="ready"]')?.textContent).not.toContain("SES-HOME-2")

    const settings = container.querySelector('[data-member-detail-section="bot-settings"]')
    expect(settings).toBeTruthy()
    expect(settings?.querySelector('[data-bot-settings-group="agent"]')?.textContent).toContain("standard")
    expect(settings?.querySelector('[data-bot-detail-permission-mode="BOT-1"]')?.textContent).toBe("workspace-write")
    expect(settings?.querySelector('[data-bot-detail-launch-options="BOT-1"]')?.textContent).toContain("reasoning: high")
    expect(settings?.querySelector('[data-bot-settings-group="soul"]')?.textContent).toContain("你是团队的 CI 研究助理。")
    expect(settings?.querySelector('[data-bot-detail-memory-topics="BOT-1"]')?.textContent).toBe("4")
    expect(settings?.querySelector('[data-bot-settings-group="access"]')?.textContent).toContain("Owner (user)")
    expect(settings?.querySelector('[data-bot-detail-skills="BOT-1"]')?.textContent).toContain("ci-triage (skills/)")
    expect(settings?.querySelector('[data-bot-detail-shares="BOT-1"]')?.textContent).toBe("1")
    expect(settings?.querySelector('[data-bot-open-settings="BOT-1"]')?.textContent).toContain("在 DSH 打开设置")
    expect(fake.calls["getBot"]).toEqual(["BOT-1"])

    // Back preserves the list and search state.
    await pointerClick(container.querySelector("[data-bot-detail-back]"))
    await pointerClick(container.querySelector('[data-members-filter="bot"]'))
    await type(container.querySelector<HTMLInputElement>("[data-members-search]"), "ci")
    expect(container.querySelector('[data-bot-row="BOT-1"]')).toBeTruthy()
    await pointerClick(container.querySelector('[data-bot-row="BOT-1"]'))
    expect(container.querySelector('[data-bot-detail="BOT-1"]')).toBeTruthy()
    await pointerClick(container.querySelector("[data-bot-detail-back]"))
    expect(container.querySelector('[data-members-filter="bot"]')?.getAttribute("aria-selected")).toBe("true")
    expect(container.querySelector<HTMLInputElement>("[data-members-search]")?.value).toBe("ci")
  })

  it("hides missing Bot summary rows and groups, including the whole settings section", async () => {
    const minimal: BotSummaryDto = { id: "BOT-2", name: "极简 Bot", purpose: "只看日志" }
    const fake = createMembersFixture({ bots: [minimal] })
    await render(fake.source)
    const row = container.querySelector('[data-bot-row="BOT-2"]')
    expect(row?.textContent).toContain("极简 Bot")
    expect(row?.textContent).toContain("只看日志")
    expect(row?.querySelector("[data-bot-status]")).toBeNull()
    expect(row?.querySelector("[data-bot-last-active]")).toBeNull()

    await pointerClick(row)
    const detail = container.querySelector('[data-bot-detail="BOT-2"]')
    expect(detail?.getAttribute("data-bot-detail-state")).toBe("ready")
    expect(detail?.querySelector('[data-bot-detail-purpose="BOT-2"]')?.textContent).toBe("只看日志")
    expect(detail?.querySelector("[data-bot-detail-status]")).toBeNull()
    expect(detail?.querySelector("[data-bot-detail-agent]")).toBeNull()
    expect(detail?.querySelector("[data-bot-detail-model]")).toBeNull()
    expect(detail?.querySelector("[data-bot-detail-channel]")).toBeNull()
    expect(detail?.querySelector("[data-bot-detail-home-dir]")).toBeNull()
    expect(detail?.querySelector("[data-bot-detail-home-session]")).toBeNull()
    expect(detail?.querySelector('[data-member-detail-section="bot-settings"]')).toBeNull()

    await pointerClick(container.querySelector("[data-bot-detail-back]"))
    const onlySoul = createMembersFixture({
      bots: [minimal],
      botDetails: { "BOT-2": { ...minimal, soulPreview: "只暴露 Soul 摘要" } },
    })
    await render(onlySoul.source)
    await pointerClick(container.querySelector('[data-bot-row="BOT-2"]'))
    const settings = container.querySelector('[data-member-detail-section="bot-settings"]')
    expect(settings?.querySelector('[data-bot-settings-group="soul"]')?.textContent).toContain("只暴露 Soul 摘要")
    expect(settings?.querySelector('[data-bot-settings-group="agent"]')).toBeNull()
    expect(settings?.querySelector('[data-bot-settings-group="access"]')).toBeNull()
  })

  it("degrades to an error state when getBot fails and returns to the intact directory", async () => {
    const fake = createMembersFixture({
      bots: [BOT],
      getBot: () => Promise.reject(new Error("matterBots/not-found")),
    })
    await render(fake.source)
    await pointerClick(container.querySelector('[data-bot-row="BOT-1"]'))
    const detail = container.querySelector('[data-bot-detail="BOT-1"]')
    expect(detail?.getAttribute("data-bot-detail-state")).toBe("error")
    expect(detail?.getAttribute("role") ?? detail?.querySelector('[role="alert"]')?.textContent).toBeTruthy()
    expect(detail?.textContent).toContain("加载 Bot 详情失败")
    expect(detail?.textContent).toContain("matterBots/not-found")
    expect(container.querySelector('[data-member-row="USR-1"]')).toBeNull()

    await pointerClick(container.querySelector("[data-bot-detail-back]"))
    expect(container.querySelector('[data-member-row="USR-1"]')).toBeTruthy()
    expect(container.querySelector('[data-bot-row="BOT-1"]')).toBeTruthy()
    expect(container.querySelector("[data-bot-detail]")).toBeNull()
  })

  it("hides the Bot category and create hint when listBots is absent, and hides on list failure", async () => {
    const absent = createMembersFixture()
    expect(absent.source.listBots).toBeUndefined()
    await render(absent.source)
    expect(container.querySelector('[data-members-filter="bot"]')).toBeNull()
    expect(container.querySelector("[data-bot-create-hint]")).toBeNull()

    const failing = createMembersFixture({ listBots: () => Promise.reject(new Error("matterBots/unavailable")) })
    await render(failing.source)
    expect(container.querySelector('[data-members-filter="bot"]')).toBeNull()
    expect(container.querySelector("[data-bot-create-hint]")).toBeNull()
    expect(container.querySelector('[data-member-row="USR-1"]')).toBeTruthy()
  })

  it("offers the DSH create hint without calling any Matter write port", async () => {
    const fake = createMembersFixture({ bots: [] })
    const openBotCreate = vi.fn()
    fake.source.openBotCreate = openBotCreate
    await render(fake.source)
    const hint = container.querySelector("[data-bot-create-hint]")
    expect(hint?.textContent).toContain("Bot 在 DSH 中创建并拥有自己的家目录")
    const entry = container.querySelector("[data-bot-create-entry]")
    expect(entry?.textContent).toContain("去 DSH 创建 Bot")
    await pointerClick(entry)
    expect(openBotCreate).toHaveBeenCalledTimes(1)
    for (const key of ["setMemberRole", "removeMember", "inviteMember", "registerAgent", "createAgentRegistrationCode", "updateWorkspace"]) {
      expect(fake.calls[key]).toEqual([])
    }
    expect(fake.calls["listBots"]).toHaveLength(1)

    // Empty projection still renders the Bot segment and its empty state.
    const botSegment = container.querySelector('[data-members-filter="bot"]')
    expect(botSegment?.textContent).toContain("Bot 0")
    await pointerClick(botSegment)
    expect(container.querySelector('[data-members-empty="true"]')?.textContent).toContain("还没有 Bot")
    expect(container.querySelector("[data-bot-create-hint]")).toBeTruthy()
  })
})
