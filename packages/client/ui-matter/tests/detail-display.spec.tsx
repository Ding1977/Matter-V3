// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { IssueDetailDto, MatterIssueSource } from "../src/client/contract/index.ts"
import { registerDetailBlock } from "../src/client/detail/registry.ts"
import { DETAIL_VIEWS_STORAGE_KEY, readDetailViewsState } from "../src/client/detail/layout.ts"
import { createTranslator } from "../src/client/locale.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import { IssueDetailView } from "../src/client/views/IssueDetailView.tsx"
import { installDomShims } from "./dom-env.ts"

const t = createTranslator()

const detail: IssueDetailDto = {
  issue: {
    id: "ISS-1",
    workspaceId: "default",
    title: "详情容器测试",
    status: "todo",
    issueType: "task",
    priority: "p1",
    areas: [],
    labels: [],
    md: "正文内容",
    rev: 1,
    contentRev: 1,
    createdAt: 1,
    updatedAt: 1,
  },
  assignees: [],
  links: [],
}

const source: MatterIssueSource = {
  list: () => Promise.resolve([detail.issue]),
  get: () => Promise.resolve(detail),
  create: () => Promise.reject(new Error("unused")),
}

let container: HTMLDivElement
let root: Root
let disposers: (() => void)[] = []

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  installDomShims()
  window.localStorage.clear()
  disposers = []
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  for (const dispose of disposers) dispose()
  disposers = []
  container.remove()
  document.head.innerHTML = ""
})

/** Let promises settle inside act. */
async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

/** Find a button by its trimmed text. */
function buttonWith(text: string, scope: ParentNode = container): HTMLButtonElement | undefined {
  return Array.from(scope.querySelectorAll("button")).find((button) => button.textContent?.trim().includes(text))
}

/** Build a pointer event with jsdom fallback when PointerEvent is absent. */
function pointer(type: string, init: { pointerId: number; clientX: number; clientY: number; button?: number }): Event {
  const { pointerId, ...mouse } = init
  if (typeof PointerEvent === "function") {
    return new PointerEvent(type, { ...mouse, pointerId, bubbles: true, cancelable: true })
  }
  const event = new MouseEvent(type, { ...mouse, bubbles: true, cancelable: true })
  Object.defineProperty(event, "pointerId", { value: pointerId })
  return event
}

/** Click one element inside act. */
async function click(element: Element | null | undefined): Promise<void> {
  await act(async () => { element?.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
}

describe("IssueDetailView display controller", () => {
  it("renders a plugin-contributed detail block after registration and removes it on dispose", async () => {
    const dispose = registerDetailBlock({
      id: "test/extra",
      scope: "issue",
      order: 40,
      title: () => "插件块",
      group: () => "扩展",
      render: () => "插件内容",
    })
    disposers.push(dispose)
    await act(async () => { root.render(<IssueDetailView source={source} t={t} issueId="ISS-1" />) })
    await flush()
    expect(container.textContent).toContain("插件内容")
    expect(container.querySelector('[data-detail-block="test/extra"]')).toBeTruthy()
    await act(async () => { dispose() })
    expect(container.textContent).not.toContain("插件内容")
    expect(container.querySelector('[data-detail-block="test/extra"]')).toBeNull()
  })

  it("renders all assembled blocks inside the page container with one view tab bar", async () => {
    await act(async () => { root.render(<IssueDetailView source={source} t={t} issueId="ISS-1" />) })
    await flush()
    expect(container.querySelectorAll("[role=tablist]")).toHaveLength(1)
    expect(container.querySelector('[role=tablist][aria-label="详情视图"]')).toBeTruthy()
    expect(Array.from(container.querySelectorAll("[data-detail-block]")).map((node) => node.getAttribute("data-detail-block"))).toEqual(["properties", "body", "activity"])
    expect(container.textContent).toContain("状态")
    expect(container.textContent).toContain("正文内容")

    await click(buttonWith("显示"))
    await flush()
    expect(buttonWith("分组", document.body)).toBeUndefined()
    expect(buttonWith("分栏", document.body)).toBeUndefined()
    expect(window.localStorage.getItem(DETAIL_VIEWS_STORAGE_KEY)).toBeTruthy()
  })

  it("collapses the properties block and renders the body block with a divider instead of a heading", async () => {
    await act(async () => { root.render(<IssueDetailView source={source} t={t} issueId="ISS-1" />) })
    await flush()
    const properties = container.querySelector<HTMLElement>('[data-detail-block="properties"]')
    const toggle = properties?.querySelector<HTMLButtonElement>('[data-detail-block-toggle="properties"]')
    const content = properties?.querySelector<HTMLElement>('[data-detail-block-content="properties"]')
    expect(toggle?.getAttribute("aria-expanded")).toBe("true")
    expect(toggle?.getAttribute("aria-label")).toBe("收起 属性")
    expect(content?.hidden).toBe(false)
    expect(properties?.querySelector('[data-prop="status"]')).toBeTruthy()

    await click(toggle)
    expect(toggle?.getAttribute("aria-expanded")).toBe("false")
    expect(toggle?.getAttribute("aria-label")).toBe("展开 属性")
    expect(content?.hidden).toBe(true)
    expect(properties?.querySelector('[data-prop="status"]')).toBeTruthy()

    await click(toggle)
    expect(content?.hidden).toBe(false)

    const body = container.querySelector<HTMLElement>('[data-detail-block="body"]')
    expect(body?.querySelector('hr[data-detail-block-divider="body"]')).toBeTruthy()
    expect(body?.querySelector('[data-detail-block-head="body"]')).toBeNull()
    expect(body?.textContent).toContain("正文内容")

    const activity = container.querySelector<HTMLElement>('[data-detail-block="activity"]')
    const activityToggle = activity?.querySelector<HTMLButtonElement>('[data-detail-block-toggle="activity"]')
    const activityContent = activity?.querySelector<HTMLElement>('[data-detail-block-content="activity"]')
    expect(activityToggle?.getAttribute("aria-expanded")).toBe("true")
    expect(activityToggle?.getAttribute("aria-label")).toBe("收起 活动")
    expect(activityToggle?.textContent).toContain("活动")
    await click(activityToggle)
    expect(activityToggle?.getAttribute("aria-expanded")).toBe("false")
    expect(activityToggle?.getAttribute("aria-label")).toBe("展开 活动")
    expect(activityContent?.hidden).toBe(true)
    await click(activityToggle)
    expect(activityContent?.hidden).toBe(false)
  })

  it("renames and deletes view tabs and drags blocks with switches", async () => {
    await act(async () => { root.render(<IssueDetailView source={source} t={t} issueId="ISS-1" />) })
    await flush()

    const viewTablist = (): Element => container.querySelector('[role="tablist"][aria-label="详情视图"]') as Element
    const viewTabs = (): string[] => Array.from(viewTablist().querySelectorAll('[role="tab"]')).map((node) => node.textContent?.trim() ?? "")
    const blockOrder = (): string[] => Array.from(container.querySelectorAll("[data-detail-block]")).map((node) => node.getAttribute("data-detail-block") ?? "")
    const blockByLabel = (label: string): HTMLButtonElement | undefined => Array.from(document.body.querySelectorAll("button")).find((button) => button.getAttribute("aria-label") === label) as HTMLButtonElement | undefined
    const typeInto = async (input: HTMLInputElement | null, value: string): Promise<void> => {
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
        setter?.call(input, value)
        input?.dispatchEvent(new Event("input", { bubbles: true }))
      })
    }
    const pressEnter = async (input: HTMLInputElement | null): Promise<void> => {
      await act(async () => { input?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })) })
    }

    expect(viewTabs()).toEqual(["默认视图"])
    expect(blockOrder()).toEqual(["properties", "body", "activity"])
    expect(viewTablist().querySelector('button[aria-label^="删除视图"]')).toBeNull()
    const plus = blockByLabel("新建视图")
    expect(plus).toBeTruthy()
    expect(viewTablist().compareDocumentPosition(plus as Node) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    await click(plus)
    await flush()
    const nameInput = document.body.querySelector('input[aria-label="视图名称"]') as HTMLInputElement | null
    expect(nameInput?.value).toBeTruthy()
    await typeInto(nameInput, "我的视图")
    await pressEnter(nameInput)
    await flush()
    expect(viewTabs()).toEqual(["默认视图", "我的视图"])
    expect(viewTablist().querySelector('button[aria-label="删除视图：我的视图"]')).toBeTruthy()
    expect(viewTablist().querySelector('button[aria-label="删除视图：默认视图"]')).toBeNull()

    await click(buttonWith("显示"))
    await flush()
    const hideBody = document.body.querySelector('button[role="switch"][aria-label="显示 正文"]') as HTMLButtonElement | null
    expect(hideBody?.getAttribute("aria-checked")).toBe("true")
    await click(hideBody ?? undefined)
    await flush()
    expect(hideBody?.getAttribute("aria-checked")).toBe("false")
    expect(blockOrder()).toEqual(["properties", "activity"])
    expect(container.querySelector('[data-detail-block="body"]')).toBeNull()

    const dragHandle = blockByLabel("拖动排序 活动")
    const dropRow = document.body.querySelector('[data-detail-block-row="properties"]') as HTMLElement | null
    expect(dragHandle).toBeTruthy()
    expect(dropRow).toBeTruthy()
    expect(dragHandle?.hasAttribute("draggable")).toBe(false)
    dropRow!.getBoundingClientRect = () => ({ top: 100, height: 30, bottom: 130, left: 0, right: 200, width: 200, x: 0, y: 100, toJSON: () => ({}) }) as DOMRect
    await act(async () => {
      dragHandle?.dispatchEvent(pointer("pointerdown", { pointerId: 1, clientX: 10, clientY: 10, button: 0 }))
    })
    await act(async () => {
      window.dispatchEvent(pointer("pointermove", { pointerId: 1, clientX: 10, clientY: 115 }))
    })
    expect(dropRow?.getAttribute("data-drop-target")).toBe("true")
    await act(async () => {
      window.dispatchEvent(pointer("pointerup", { pointerId: 1, clientX: 10, clientY: 115 }))
    })
    await flush()
    expect(blockOrder()).toEqual(["activity", "properties"])

    await click(buttonWith("显示", document.body))
    await flush()
    await click(Array.from(viewTablist().querySelectorAll('[role="tab"]')).find((node) => node.textContent?.trim() === "默认视图"))
    await flush()
    expect(blockOrder()).toEqual(["properties", "body", "activity"])

    await click(Array.from(viewTablist().querySelectorAll('[role="tab"]')).find((node) => node.textContent?.trim() === "我的视图"))
    await flush()
    expect(blockOrder()).toEqual(["activity", "properties"])
    const stored = readDetailViewsState(window.localStorage)
    expect(stored.views).toHaveLength(2)
    expect(stored.views[1]?.hidden).toEqual(["body"])
    expect(stored.views[1]?.order).toEqual(["activity", "properties", "body"])

    const customTab = Array.from(viewTablist().querySelectorAll('[role="tab"]')).find((node) => node.textContent?.trim() === "我的视图")
    await act(async () => { customTab?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })) })
    await flush()
    const renameInput = document.body.querySelector('input[aria-label="视图名称"]') as HTMLInputElement | null
    await typeInto(renameInput, "评审视图")
    await pressEnter(renameInput)
    await flush()
    expect(viewTabs()).toEqual(["默认视图", "评审视图"])

    const defaultTab = Array.from(viewTablist().querySelectorAll('[role="tab"]')).find((node) => node.textContent?.trim() === "默认视图")
    await act(async () => { defaultTab?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })) })
    await flush()
    const defaultInput = document.body.querySelector('input[aria-label="视图名称"]') as HTMLInputElement | null
    await typeInto(defaultInput, "总览")
    await pressEnter(defaultInput)
    await flush()
    expect(viewTabs()).toEqual(["总览", "评审视图"])
    expect(viewTablist().querySelector('button[aria-label="删除视图：总览"]')).toBeNull()
    expect(readDetailViewsState(window.localStorage).views[0]?.name).toBe("总览")

    await click(viewTablist().querySelector('button[aria-label="删除视图：评审视图"]'))
    await flush()
    expect(viewTabs()).toEqual(["总览"])
    expect(buttonWith("评审视图")).toBeUndefined()
  })

  it("shows session-linked review and timeline blocks and opens the review resource", async () => {
    const opened: string[] = []
    const sample = createSampleIssueSource()
    const sampleSource: MatterIssueSource = {
      ...sample,
      openSessionResource: (address) => { opened.push(address) },
    }
    await act(async () => { root.render(<IssueDetailView source={sampleSource} t={t} issueId="ISS-21" />) })
    await flush()

    expect(container.textContent).toContain("Turn 3 · 列表页与新建弹层")
    expect(container.textContent).toContain("6 个文件")
    expect(container.textContent).toContain("右栏工单列表接入")
    await click(buttonWith("打开评审"))
    expect(opened).toEqual(["dsh-resource://changes-review/session/sess-21/42/3"])

    expect(container.textContent).toContain("详情容器与显示控制器")
    expect(container.textContent).toContain("2/3 已完成")
    expect(container.textContent).toContain("标签 / 分组 / 分栏")
  })

  it("does not persist the localized default name when a rename is dismissed unchanged", async () => {
    await act(async () => { root.render(<IssueDetailView source={source} t={t} issueId="ISS-1" />) })
    await flush()
    await act(async () => {
      container.querySelector('[role="tab"]')?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))
    })
    await flush()
    const input = document.body.querySelector('input[aria-label="视图名称"]') as HTMLInputElement
    expect(input.value).toBe("默认视图")
    await act(async () => { input.dispatchEvent(new FocusEvent("focusout", { bubbles: true })) })
    await flush()
    expect(readDetailViewsState(window.localStorage).views[0]?.name).toBe("")
    expect(Array.from(container.querySelectorAll('[role="tab"]')).map((node) => node.textContent?.trim())).toEqual(["默认视图"])
  })

  it("renders an unnamed stored view with the English fallback and only persists an actual rename", async () => {
    const en = createTranslator({ defaultDetailView: "Default view", customDetailView: "View" })
    window.localStorage.setItem(DETAIL_VIEWS_STORAGE_KEY, JSON.stringify({
      views: [
        { id: "default", name: "", builtin: true, order: [], hidden: [] },
        { id: "view-2", name: "", builtin: false, order: [], hidden: [] },
      ],
      activeViewId: "view-2",
    }))
    await act(async () => { root.render(<IssueDetailView source={source} t={en} issueId="ISS-1" />) })
    await flush()
    const tabs = (): (string | undefined)[] => Array.from(container.querySelectorAll('[role="tab"]')).map((node) => node.textContent?.trim())
    expect(tabs()).toEqual(["Default view", "View"])
    const activeTab = container.querySelector('[role="tab"][aria-selected="true"]')
    await act(async () => { activeTab?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })) })
    await flush()
    const unnamed = document.body.querySelector('input[aria-label="视图名称"]') as HTMLInputElement
    expect(unnamed.value).toBe("View")
    await act(async () => { unnamed.dispatchEvent(new FocusEvent("focusout", { bubbles: true })) })
    await flush()
    expect(readDetailViewsState(window.localStorage).views[1]?.name).toBe("")
    expect(tabs()).toEqual(["Default view", "View"])

    const reopened = container.querySelector('[role="tab"][aria-selected="true"]')
    await act(async () => { reopened?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })) })
    await flush()
    const input = document.body.querySelector('input[aria-label="视图名称"]') as HTMLInputElement
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
      setter?.call(input, "Review")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })) })
    await flush()
    expect(readDetailViewsState(window.localStorage).views[1]?.name).toBe("Review")
    expect(tabs()).toEqual(["Default view", "Review"])
  })
})
