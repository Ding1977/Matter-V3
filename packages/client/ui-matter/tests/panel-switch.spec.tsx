// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it } from "vitest"
import { MatterIssuePanel } from "../src/client/panel.tsx"
import { IssueDetail } from "../src/client/detail.tsx"
import { createTranslator } from "../src/client/locale.ts"

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const mounted: { readonly container: HTMLDivElement; readonly root: Root }[] = []

/**
 * Mount the panel inside `act`.
 * @returns the container and root.
 */
async function mountPanel(): Promise<{ readonly container: HTMLDivElement; readonly root: Root }> {
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  await act(async () => {
    root.render(<MatterIssuePanel slot={{}} t={createTranslator()} />)
  })
  const entry = { container, root }
  mounted.push(entry)
  return entry
}

afterEach(async () => {
  for (const entry of mounted.splice(0)) {
    await act(async () => { entry.root.unmount() })
    entry.container.remove()
  }
})

/**
 * 找出包含某段文本的行命中区。
 *
 * 行内有 checkbox 时模板用 `hit: "none"`：整行点击由可聚焦的 `[role="link"]` 容器承载，
 * 不再是 `<button>`。
 * @param container - mounted DOM.
 * @param text - row text fragment.
 * @returns the clickable hit area, if any.
 */
function rowContaining(container: HTMLElement, text: string): HTMLElement | null {
  const row = [...container.querySelectorAll<HTMLElement>('[data-ui-template="list"] li')]
    .find((item) => item.textContent?.includes(text))
  return row?.querySelector<HTMLElement>('[role="link"], button') ?? null
}

/**
 * 元素自身或祖先是否带 `hidden`。
 * @param element - element to inspect.
 * @returns true when hidden.
 */
function isHidden(element: Element | null): boolean {
  let current: Element | null = element
  while (current !== null) {
    if (current.hasAttribute("hidden")) return true
    current = current.parentElement
  }
  return false
}

describe("MatterIssuePanel list ↔ detail", () => {
  it("starts on the list with one row per sample", async () => {
    const { container } = await mountPanel()
    expect(container.querySelector('[data-matter-panel="issue"]')).not.toBeNull()
    expect(container.querySelectorAll('[data-ui-template="list"] li')).toHaveLength(4)
    expect(container.querySelector('[data-matter-panel="issue-detail"]')).toBeNull()
  })

  it("opens the detail of the clicked row", async () => {
    const { container } = await mountPanel()
    const row = rowContaining(container, "ISS-1")
    expect(row).not.toBeNull()
    await act(async () => {
      row?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })

    expect(container.querySelector('[data-matter-panel="issue-detail"]')).not.toBeNull()
    expect(container.querySelector('[data-matter-panel="issue-detail"] h1')?.textContent).toBe("模板几何在真实客户端里生效")
    expect(container.querySelector('[data-detail-unit="property"]')).not.toBeNull()
    // 列表仍在 DOM 里但不显示：两态不同时可见。
    expect(isHidden(container.querySelector('[data-matter-panel="issue"]'))).toBe(true)
  })

  it("returns to the same list, not a fresh one", async () => {
    const { container } = await mountPanel()
    const listRoot = container.querySelector('[data-ui-template="list"]')

    await act(async () => {
      rowContaining(container, "ISS-2")?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    const back = container.querySelector<HTMLButtonElement>('button[aria-label="返回列表"]')
    expect(back).not.toBeNull()
    await act(async () => {
      back?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })

    expect(container.querySelectorAll('[data-ui-template="list"] li')).toHaveLength(4)
    // 同一个列表根节点（组件没卸载），折叠与选中状态因此保留。
    expect(container.querySelector('[data-ui-template="list"]')).toBe(listRoot)
    expect(isHidden(container.querySelector('[data-matter-panel="issue"]'))).toBe(false)
    expect(container.querySelector('[data-matter-panel="issue-detail"]')).toBeNull()
  })

  it("renders the none slot for an unknown id", async () => {
    const container = document.createElement("div")
    document.body.append(container)
    const root = createRoot(container)
    mounted.push({ container, root })
    await act(async () => {
      root.render(<IssueDetail issueId="ISS-404" onBack={() => undefined} t={createTranslator()} />)
    })
    expect(container.querySelector('[data-detail-state="none"]')).not.toBeNull()
    expect(container.textContent).toContain("这条工单不存在")
  })
})

describe("MatterIssuePanel group collapse", () => {
  it("collapses a group and restores it on a second toggle", async () => {
    const { container } = await mountPanel()
    const rowCount = (): number => container.querySelectorAll('[data-ui-template="list"] li').length
    expect(rowCount()).toBe(4)

    const head = container.querySelector<HTMLButtonElement>('[data-ui-template="list"] button[aria-expanded="true"]')
    expect(head).not.toBeNull()
    await act(async () => {
      head?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    expect(rowCount()).toBe(2)

    const collapsedHead = container.querySelector<HTMLButtonElement>('[data-ui-template="list"] button[aria-expanded="false"]')
    await act(async () => {
      collapsedHead?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    expect(rowCount()).toBe(4)
  })
})

/**
 * 给受控 input 赋值并触发 React 的 onChange。
 * @param input - 目标输入框。
 * @param value - 新值。
 */
async function type(input: HTMLInputElement, value: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
  await act(async () => {
    setter?.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

describe("MatterIssuePanel toolbar", () => {
  it("filters rows by title fragment", async () => {
    const { container } = await mountPanel()
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')
    expect(input).not.toBeNull()
    await type(input as HTMLInputElement, "Remote")
    expect(container.querySelectorAll('[data-ui-template="list"] li')).toHaveLength(1)
    expect(container.textContent).toContain("接入 issue Remote 端口")
  })

  it("shows the empty slot when nothing matches", async () => {
    const { container } = await mountPanel()
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')
    await type(input as HTMLInputElement, "不存在的编号")
    expect(container.querySelector('[data-ui-template="state"]')).not.toBeNull()
    expect(container.textContent).toContain("还没有工单")
  })

  it("filters by one status pill", async () => {
    const { container } = await mountPanel()
    const done = [...container.querySelectorAll<HTMLButtonElement>('[role="group"] button')]
      .find((button) => button.textContent === "已完成")
    expect(done).not.toBeUndefined()
    await act(async () => {
      done?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    expect(done?.getAttribute("aria-pressed")).toBe("true")
    expect(container.querySelectorAll('[data-ui-template="list"] li')).toHaveLength(1)
  })

  it("toggles the row density", async () => {
    const { container } = await mountPanel()
    const list = (): Element | null => container.querySelector('[data-ui-template="list"]')
    expect(list()?.getAttribute("data-density")).toBe("normal")
    const density = [...container.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "标准")
    expect(density).not.toBeUndefined()
    await act(async () => {
      density?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    expect(list()?.getAttribute("data-density")).toBe("compact")
    expect(density?.getAttribute("aria-pressed")).toBe("true")
  })
})

describe("MatterIssuePanel row selection", () => {
  it("marks the row selected when its checkbox is checked", async () => {
    const { container } = await mountPanel()
    const row = [...container.querySelectorAll<HTMLElement>('[data-ui-template="list"] li')]
      .find((item) => item.textContent?.includes("ISS-1"))
    expect(row?.getAttribute("data-selected")).toBe("false")

    const checkbox = row?.querySelector<HTMLInputElement>('input[type="checkbox"]')
    expect(checkbox).not.toBeNull()
    await act(async () => {
      checkbox?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    expect(row?.getAttribute("data-selected")).toBe("true")
  })

  it("renders the Linear field order inside a row", async () => {
    const { container } = await mountPanel()
    const row = [...container.querySelectorAll<HTMLElement>('[data-ui-template="list"] li')]
      .find((item) => item.textContent?.includes("ISS-1"))
    const cells = [...(row?.querySelectorAll<HTMLElement>("[data-cell]") ?? [])].map((cell) => cell.dataset.cell)
    // 优先级 → 状态 → 标签 → 负责人 → 时间（编号是纯文本，不占 data-cell）
    expect(cells).toEqual(["priority", "status", "tags", "assignee", "time"])
  })
})
