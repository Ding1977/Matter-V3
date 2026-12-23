// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createTranslator } from "../src/client/locale.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import type { MatterIssueSource } from "../src/client/contract/index.ts"
import { MatterCentralPage } from "../src/client/views/MatterCentralPage.tsx"
import { installDomShims } from "./dom-env.ts"

const t = createTranslator()
let container: HTMLDivElement
let root: Root

/** jsdom lacks layout geometry ProseMirror reads while handling Enter. */
function installEditorGeometry(): void {
  const rect = (): DOMRect => ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) }) as DOMRect
  Range.prototype.getClientRects = Range.prototype.getClientRects ?? (() => [] as unknown as DOMRectList)
  Range.prototype.getBoundingClientRect = Range.prototype.getBoundingClientRect ?? rect
  HTMLElement.prototype.getClientRects = HTMLElement.prototype.getClientRects ?? (() => [] as unknown as DOMRectList)
  HTMLElement.prototype.getBoundingClientRect = HTMLElement.prototype.getBoundingClientRect ?? rect
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  installDomShims()
  installEditorGeometry()
  window.localStorage.clear()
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

async function render(source: MatterIssueSource): Promise<void> {
  await act(async () => {
    root.render(<MatterCentralPage domain="projects" source={source} sourceKind="sample" t={t} />)
  })
  await flush()
}

async function openProject(): Promise<HTMLElement> {
  const button = Array.from(container.querySelectorAll("button")).find(entry => entry.textContent?.includes("Matter 客户端 v2") === true)
  expect(button).toBeTruthy()
  await act(async () => { button?.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
  await flush()
  const detail = container.querySelector<HTMLElement>('[data-matter-project-detail="PRJ-1"]')
  expect(detail).toBeTruthy()
  return detail!
}

describe("project overview editor", () => {
  it("shows a table-bearing overview read-only instead of crashing", async () => {
    const sample = createSampleIssueSource()
    const blocksJson = JSON.stringify([
      { id: "t1", rev: 1, type: "table", rows: [["列一", "列二"], ["甲", "乙"]] },
      { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "说明" }] },
    ])
    const source: MatterIssueSource = {
      ...sample,
      getDocumentForEditor: (documentId) => sample.getDocumentForEditor!(documentId).then(editor => documentId === "DOC-3"
        ? { ...editor, md: "", blocksJson }
        : editor),
    }
    await render(source)
    const detail = await openProject()
    expect(detail.querySelector('[data-overview-readonly="true"]')).toBeTruthy()
    expect(detail.querySelector('[data-matter-readonly-blocks=""]')).toBeTruthy()
    expect(detail.querySelector(".bn-editor")).toBeNull()
    expect(detail.querySelector("table")).toBeTruthy()
    expect(detail.textContent).toContain("列一")
    expect(detail.textContent).toContain("说明")
    expect(detail.textContent).toContain(t("editorUnsupportedBlocks"))
  })

  it("still mounts the editable editor for the editable prose subset", async () => {
    await render(createSampleIssueSource())
    const detail = await openProject()
    expect(detail.querySelector('[data-overview-readonly="true"]')).toBeNull()
    expect(detail.querySelector('[data-project-overview-editor] .bn-editor')).toBeTruthy()
  })
})
