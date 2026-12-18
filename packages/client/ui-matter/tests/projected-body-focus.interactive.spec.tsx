// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ProjectionNodeDto, ProjectionNodeLocatorDto } from "@matter/references-controller/types"
import { createTranslator } from "../src/client/locale.ts"
import { ProjectedBody, type ProjectedBodyFocus } from "../src/client/views/ProjectedBody.tsx"
import { installDomShims } from "./dom-env.ts"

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
})

async function render(nodes: readonly ProjectionNodeDto[] | undefined, nodeLocators?: readonly ProjectionNodeLocatorDto[], focus?: ProjectedBodyFocus, contentStatus = "ok"): Promise<void> {
  await act(async () => {
    root.render(<ProjectedBody nodes={nodes} contentStatus={contentStatus} t={t} nodeLocators={nodeLocators} focus={focus} />)
  })
}

const nodes: ProjectionNodeDto[] = [
  { kind: "heading", level: 2, inline: [{ kind: "text", text: "标题" }] },
  { kind: "paragraph", inline: [{ kind: "text", text: "第一段" }] },
  { kind: "list", ordered: false, items: [{ inline: [{ kind: "text", text: "甲" }] }] },
  { kind: "code", code: "let a = 1", language: "ts" },
  { kind: "divider" },
  { kind: "unsupported", blockType: "widget", text: "W-1" },
]

const positions: ProjectionNodeLocatorDto[] = [
  { locator: "h", line: 0 }, { locator: "p1", line: 0 }, { locator: "l1", line: 0 },
  { locator: "c1", line: 0 }, { locator: "d1", line: 0 }, { locator: "u1", line: 0 },
]

function located(): Array<{ locator: string | null; line: string | null; focused: string | null }> {
  return Array.from(container.querySelectorAll("[data-projection-locator]")).map((node) => ({
    locator: node.getAttribute("data-projection-locator"),
    line: node.getAttribute("data-projection-line"),
    focused: node.getAttribute("data-projection-focused"),
  }))
}

describe("ProjectedBody node positions and focus", () => {
  it("keeps the unpositioned output free of locator, line and focus attributes", async () => {
    await render(nodes)
    expect(container.querySelector("[data-projection-locator]")).toBeNull()
    expect(container.querySelector("[data-projection-line]")).toBeNull()
    expect(container.querySelector("[data-projection-focused]")).toBeNull()
    expect(container.querySelectorAll("[data-projection-node], h2, ul, pre, hr, [data-projection-unsupported]")).toHaveLength(6)
    // A focus request without positions never guesses a node or scrolls.
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView")
    scroll.mockClear()
    await render(nodes, undefined, { index: 1 })
    expect(container.querySelector("[data-projection-focused]")).toBeNull()
    expect(scroll).not.toHaveBeenCalled()
    // A partial or oversized locator list is rejected as a whole rather than shifting positions.
    await render(nodes, positions.slice(0, 5))
    expect(container.querySelector("[data-projection-locator]")).toBeNull()
    await render(nodes, [...positions, { locator: "extra", line: 0 }])
    expect(container.querySelector("[data-projection-locator]")).toBeNull()
    scroll.mockRestore()
  })

  it("attaches each reported locator and line to its node and highlights only the focused one", async () => {
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView")
    scroll.mockClear()
    await render(nodes, positions, { index: 2 })
    expect(located()).toEqual([
      { locator: "h", line: "0", focused: null },
      { locator: "p1", line: "0", focused: null },
      { locator: "l1", line: "0", focused: "true" },
      { locator: "c1", line: "0", focused: null },
      { locator: "d1", line: "0", focused: null },
      { locator: "u1", line: "0", focused: null },
    ])
    const focused = container.querySelector('[data-projection-focused="true"]')!
    expect(focused.tagName).toBe("UL")
    expect(focused.classList.length).toBeGreaterThan(0)
    expect(scroll).toHaveBeenCalledTimes(1)
    expect(scroll).toHaveBeenCalledWith({ block: "center" })

    // Moving focus highlights the next node and scrolls to it.
    await render(nodes, positions, { index: 4 })
    expect(container.querySelectorAll('[data-projection-focused="true"]')).toHaveLength(1)
    expect(container.querySelector('[data-projection-focused="true"]')?.tagName).toBe("HR")
    expect(scroll).toHaveBeenCalledTimes(2)

    // The same index with a new nonce brings it back into view without changing the highlight.
    await render(nodes, positions, { index: 4, nonce: 1 })
    expect(scroll).toHaveBeenCalledTimes(3)
    expect(container.querySelectorAll('[data-projection-focused="true"]')).toHaveLength(1)
    expect(container.querySelector('[data-projection-focused="true"]')?.tagName).toBe("HR")

    // Out-of-range or non-integer focus keeps positions but highlights nothing.
    for (const index of [-1, 6, 1.5, Number.NaN]) {
      const before = scroll.mock.calls.length
      await render(nodes, positions, { index })
      expect(container.querySelectorAll("[data-projection-locator]")).toHaveLength(6)
      expect(container.querySelector("[data-projection-focused]")).toBeNull()
      expect(scroll.mock.calls.length).toBe(before)
    }
    scroll.mockRestore()
  })

  it("carries a locator for an empty list node that would otherwise render nothing", async () => {
    const empty: ProjectionNodeDto[] = [{ kind: "paragraph", inline: [{ kind: "text", text: "前一段" }] }, { kind: "list", ordered: false, items: [] }]
    await render(empty, [{ locator: "p", line: 0 }, { locator: "empty-list", line: 0 }], { index: 1 })
    const node = container.querySelector("[data-projection-empty-node]")!
    expect(node.getAttribute("data-projection-locator")).toBe("empty-list")
    expect(node.getAttribute("data-projection-line")).toBe("0")
    expect(node.getAttribute("data-projection-focused")).toBe("true")
    // Without positions an empty list stays silent as before.
    await render(empty)
    expect(container.innerHTML).not.toContain("data-projection-empty-node")
  })

  it("renders the unreadable and empty notices without positions, highlights or scrolling", async () => {
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView")
    scroll.mockClear()
    await render([], [], { index: 0 }, "source-unavailable")
    expect(container.querySelector('[data-projection-status="source-unavailable"]')).toBeTruthy()
    expect(container.querySelector("[data-projection-locator]")).toBeNull()
    await render([], [], { index: 0 })
    expect(container.querySelector('[data-projection-empty="true"]')).toBeTruthy()
    expect(scroll).not.toHaveBeenCalled()
    scroll.mockRestore()
  })
})
