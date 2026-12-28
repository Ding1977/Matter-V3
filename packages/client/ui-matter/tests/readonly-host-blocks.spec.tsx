// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { parseBlockArray, type Block } from "@matter/blocks"
import { ReadonlyHostBlocks } from "../src/client/editor/ReadonlyHostBlocks.tsx"
import { installDomShims } from "./dom-env.ts"

/** Parse a host tree for direct read-only rendering. */
function host(raw: unknown[]): readonly Block[] {
  return parseBlockArray(raw)
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  installDomShims()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
})

describe("ReadonlyHostBlocks", () => {
  it("expands toggle, columns and syncedBlock children recursively without dropping nested blocks", async () => {
    const blocks = host([
      {
        id: "tg1", rev: 1, type: "toggle", title: "外层标题",
        children: [
          { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "子段落" }] },
          {
            id: "tg2", rev: 1, type: "toggle", title: "内层标题",
            children: [{ id: "p2", rev: 1, type: "paragraph", inline: [{ type: "text", text: "孙段落" }] }],
          },
          { id: "t1", rev: 1, type: "table", rows: [["列一", "列二"], ["甲", "乙"]] },
        ],
      },
      {
        id: "col1", rev: 1, type: "columns",
        children: [{ id: "p3", rev: 1, type: "paragraph", inline: [{ type: "text", text: "列内容" }] }],
      },
      {
        id: "sb1", rev: 1, type: "syncedBlock", ref: "block-src",
        children: [{ id: "p4", rev: 1, type: "paragraph", inline: [{ type: "text", text: "同步内容" }] }],
      },
    ])
    await act(async () => {
      root.render(<ReadonlyHostBlocks blocks={blocks} ariaLabel="正文" />)
    })
    const toggles = container.querySelectorAll('[data-readonly-container="toggle"]')
    expect(toggles).toHaveLength(2)
    expect(toggles[0]?.textContent).toContain("外层标题")
    expect(toggles[0]?.textContent).toContain("子段落")
    expect(toggles[0]?.textContent).toContain("内层标题")
    expect(toggles[1]?.textContent).toContain("孙段落")
    expect(container.querySelector("table")).toBeTruthy()
    expect(container.querySelector('[data-readonly-container="columns"]')?.textContent).toContain("列内容")
    expect(container.querySelector('[data-readonly-container="syncedBlock"]')?.textContent).toContain("同步内容")
  })

  it("keeps unknown blocks inside container children visible with their literal text", async () => {
    const blocks = host([
      {
        id: "tg1", rev: 1, type: "toggle", title: "外层",
        children: [
          { id: "m1", rev: 1, type: "mermaid", code: "flowchart LR" },
          { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "说明" }] },
        ],
      },
    ])
    await act(async () => {
      root.render(<ReadonlyHostBlocks blocks={blocks} />)
    })
    const note = container.querySelector('[data-readonly-container="toggle"] [data-readonly-unsupported="mermaid"]')
    expect(note).toBeTruthy()
    expect(note?.textContent).toContain("flowchart LR")
    expect(container.textContent).toContain("说明")
  })

  it("renders issueRef and docRef as reference cards with their ref text", async () => {
    const blocks = host([
      { id: "ir1", rev: 1, type: "issueRef", ref: "ISS-123" },
      { id: "dr1", rev: 1, type: "docRef", ref: "DOC-456", preview: true },
    ])
    await act(async () => {
      root.render(<ReadonlyHostBlocks blocks={blocks} />)
    })
    const issue = container.querySelector('[data-reference-kind="issueRef"]')
    const doc = container.querySelector('[data-reference-kind="docRef"]')
    expect(issue?.textContent).toContain("issueRef")
    expect(issue?.textContent).toContain("ISS-123")
    expect(doc?.textContent).toContain("docRef")
    expect(doc?.textContent).toContain("DOC-456")
    expect(container.querySelector('[data-readonly-unsupported]')).toBeNull()
  })

  it("renders a toggle with empty children without throwing", async () => {
    const blocks = host([{ id: "tg1", rev: 1, type: "toggle", title: "空折叠", children: [] }])
    await act(async () => {
      root.render(<ReadonlyHostBlocks blocks={blocks} />)
    })
    const toggle = container.querySelector('[data-readonly-container="toggle"]')
    expect(toggle).toBeTruthy()
    expect(toggle?.textContent).toContain("空折叠")
  })
})
