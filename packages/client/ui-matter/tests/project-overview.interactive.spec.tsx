// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createTranslator } from "../src/client/locale.ts"
import type { MatterIssueSource } from "../src/client/contract/index.ts"
import { ProjectOverviewEditor } from "../src/client/detail/ProjectOverviewEditor.tsx"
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

async function flush(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 6; index += 1) await Promise.resolve()
  })
}

describe("ProjectOverviewEditor", () => {
  it("shows a table-bearing overview read-only instead of crashing", async () => {
    const blocksJson = JSON.stringify([
      { id: "t1", rev: 1, type: "table", rows: [["列一", "列二"], ["甲", "乙"]] },
      { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "说明" }] },
    ])
    const source = {
      getDocumentForEditor: (_documentId: string) =>
        Promise.resolve({ id: "DOC-9", md: "", blocksJson, contentRev: 1 }),
    } as unknown as MatterIssueSource
    await act(async () => {
      root.render(<ProjectOverviewEditor source={source} documentId="DOC-9" t={t} editable />)
    })
    await flush()
    expect(container.querySelector('[data-overview-readonly="true"]')).toBeTruthy()
    expect(container.querySelector('[data-matter-readonly-blocks=""]')).toBeTruthy()
    expect(container.querySelector(".bn-editor")).toBeNull()
    expect(container.querySelector("table")).toBeTruthy()
    expect(container.textContent).toContain("列一")
    expect(container.textContent).toContain("说明")
    expect(container.textContent).toContain(t("editorUnsupportedBlocks"))
  })

  it("still mounts the editable editor for the editable prose subset", async () => {
    const blocksJson = JSON.stringify([
      { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "可编辑概览" }] },
    ])
    const source = {
      getDocumentForEditor: (_documentId: string) =>
        Promise.resolve({ id: "DOC-10", md: "", blocksJson, contentRev: 1 }),
    } as unknown as MatterIssueSource
    await act(async () => {
      root.render(<ProjectOverviewEditor source={source} documentId="DOC-10" t={t} editable />)
    })
    await flush()
    expect(container.querySelector('[data-overview-readonly="true"]')).toBeNull()
    expect(container.querySelector(".bn-editor")).toBeTruthy()
    expect(container.textContent).toContain("可编辑概览")
  })
})
