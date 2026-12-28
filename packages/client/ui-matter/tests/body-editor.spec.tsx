// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { vi } from "vitest"
import type { IssueDetailDto, MatterIssueSource } from "../src/client/contract/index.ts"
import { IssueBodyEditor } from "../src/client/editor/IssueBodyEditor.tsx"
import { bootBodyEditor } from "../src/client/editor/editor.ts"
import { installEditorStyles } from "../src/client/editor/editor-styles.ts"
import { zh } from "../src/client/editor/zh-locale.ts"
import { en as enLocale } from "../src/client/editor/en-locale.ts"
import { createTranslator, en as enDictionary } from "../src/client/locale.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import { IssueDetailView } from "../src/client/views/IssueDetailView.tsx"
import { installDomShims } from "./dom-env.ts"

const t = createTranslator()

/** Minimal detail for the editor probe. */
function detail(): IssueDetailDto {
  return {
    issue: {
      id: "ISS-1",
      workspaceId: "default",
      title: "测试",
      status: "todo",
      issueType: "task",
      priority: "p1",
      areas: [],
      labels: [],
      md: "正文",
      rev: 1,
      contentRev: 1,
      createdAt: 1,
      updatedAt: 1,
    },
    assignees: [],
    links: [],
  }
}

/** jsdom lacks layout geometry ProseMirror reads while handling Enter. */
function installEditorGeometry(): void {
  const rect = (): DOMRect => ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) }) as DOMRect
  Range.prototype.getClientRects = Range.prototype.getClientRects ?? (() => [] as unknown as DOMRectList)
  Range.prototype.getBoundingClientRect = Range.prototype.getBoundingClientRect ?? rect
  HTMLElement.prototype.getClientRects = HTMLElement.prototype.getClientRects ?? (() => [] as unknown as DOMRectList)
  HTMLElement.prototype.getBoundingClientRect = HTMLElement.prototype.getBoundingClientRect ?? rect
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  installDomShims()
  installEditorGeometry()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  document.head.innerHTML = ""
})

describe("IssueBodyEditor", () => {
  it("provides the Chinese BlockNote dictionary at editor creation", () => {
    const editor = bootBodyEditor([], zh as unknown as Record<string, unknown>) as { dictionary?: { locale?: string } }
    expect(editor.dictionary?.locale).toBe("zh")
  })

  it("requests the editor payload when the host locale is English", async () => {
    const en = createTranslator({ editorLocale: "en" })
    const source = createSampleIssueSource()
    const requested: string[] = []
    const original = source.getForEditor
    source.getForEditor = (issueId) => {
      requested.push(issueId)
      return original!.call(source, issueId)
    }
    await act(async () => {
      root.render(<IssueBodyEditor source={source} issueId="ISS-18" md="正文" t={en} onSaved={() => undefined} />)
    })
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 20) }) })
    expect(requested).toEqual(["ISS-18"])
    expect(container.querySelector(".bn-editor")).toBeTruthy()
    expect(container.querySelector('[data-matter-body-editor="inline"]')).toBeTruthy()
  })


  it("ships the official English BlockNote placeholder and toolbar labels", () => {
    expect(enLocale.locale).toBe("en")
    expect(enLocale.placeholders.default).toBe("Enter text or type '/' for commands")
    expect(enLocale.formatting_toolbar.bold.tooltip).toBe("Bold")
    expect(enLocale.placeholders.default).toContain("Enter text")
    expect(enLocale.side_menu.add_block_label).toBe("Add block")
  })

  it("keeps shared editor styles until the last mounted owner releases them", () => {
    const first = installEditorStyles()
    const second = installEditorStyles()
    expect(first).not.toBe(second)
    const tags = Array.from(document.head.querySelectorAll('style[data-plugin]'))
    expect(tags.length).toBeGreaterThan(0)
    first()
    expect(Array.from(document.head.querySelectorAll('style[data-plugin]'))).toEqual(tags)
    first()
    expect(Array.from(document.head.querySelectorAll('style[data-plugin]'))).toEqual(tags)
    second()
    expect(document.head.querySelectorAll('style[data-plugin]').length).toBe(0)
    first()
    expect(document.head.querySelectorAll('style[data-plugin]').length).toBe(0)
  })

  it("degrades an unsupported block to a classified read-only host view instead of the Markdown projection", async () => {
    const source: MatterIssueSource = {
      list: () => Promise.resolve([detail().issue]),
      get: () => Promise.resolve(detail()),
      create: () => Promise.reject(new Error("unused")),
      getForEditor: () => Promise.resolve({
        id: "ISS-1",
        md: "",
        blocksJson: JSON.stringify([{ id: "m1", rev: 1, type: "mermaid", code: "flowchart LR" }]),
        contentRev: 1,
      }),
      updateContent: () => Promise.reject(new Error("unused")),
    }
    await act(async () => {
      root.render(<IssueBodyEditor source={source} issueId="ISS-1" md="正文" t={t} onSaved={() => undefined} />)
    })
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    // The unsupported block is named in the classification line; the cached
    // Markdown fallback no longer stands in for the body.
    expect(container.textContent).toContain("暂不支持编辑")
    expect(container.textContent).toContain("mermaid")
    expect(container.querySelector('[data-editor-degraded="true"]')).toBeTruthy()
    expect(container.querySelector('[data-matter-readonly-blocks=""] [data-readonly-unsupported="mermaid"]')).toBeTruthy()
    expect(container.textContent).not.toContain("正文")
    expect(container.querySelector(".bn-editor")).toBeNull()
  })

  it("renders table, callout, toggle and reference blocks read-only (not raw Markdown) when a document degrades for an unsupported block", async () => {
    const source = createSampleIssueSource()
    source.getDocumentForEditor = () => Promise.resolve({
      id: "DOC-15",
      md: "## 降级只读混排\n\n| 列1 | 列2 |\n| --- | --- |\n| 甲 | 乙 |\n\n> [!WARNING]\n> 一条警告提示块\n\n<details>\n<summary>折叠块标题</summary>\n折叠内子段落\n</details>\n\nISS-12\n\nDOC-9\n\n```mermaid\ngraph TD\n  A-->B\n```\n",
      blocksJson: JSON.stringify([
        { id: "h1", rev: 1, type: "heading", level: 2, inline: [{ type: "text", text: "降级只读混排" }] },
        { id: "t1", rev: 1, type: "table", rows: [["列1", "列2"], ["甲", "乙"]] },
        { id: "co1", rev: 1, type: "callout", tone: "warn", inline: [{ type: "text", text: "一条警告提示块" }] },
        {
          id: "tg1", rev: 1, type: "toggle", title: "折叠块标题",
          children: [{ id: "tp1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "折叠内子段落" }] }],
        },
        { id: "ir1", rev: 1, type: "issueRef", ref: "ISS-12" },
        { id: "dr1", rev: 1, type: "docRef", ref: "DOC-9" },
        { id: "m1", rev: 1, type: "mermaid", code: "graph TD\n  A-->B" },
      ]),
      contentRev: 1,
    })
    await act(async () => {
      root.render(<IssueBodyEditor source={source} documentId="DOC-15" md={undefined} t={t} onDocumentSaved={() => undefined} />)
    })
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 30) }) })
    const rootEl = container.querySelector('[data-matter-readonly-blocks=""]')
    expect(rootEl).toBeTruthy()
    expect(rootEl?.querySelector("table")).toBeTruthy()
    expect(rootEl?.querySelector('[data-tone="warn"]')?.textContent).toContain("一条警告提示块")
    expect(rootEl?.querySelector('[data-readonly-container="toggle"]')?.textContent).toContain("折叠内子段落")
    expect(rootEl?.querySelector('[data-reference-kind="issueRef"]')?.textContent).toContain("ISS-12")
    expect(rootEl?.querySelector('[data-reference-kind="docRef"]')?.textContent).toContain("DOC-9")
    expect(rootEl?.querySelector('[data-readonly-unsupported="mermaid"]')).toBeTruthy()
    expect(container.querySelector(".bn-editor")).toBeNull()
    // No raw Markdown syntax leaks into the read-only rendering.
    expect(container.textContent).not.toContain("| --- |")
    expect(container.textContent).not.toContain("> [!")
    expect(container.textContent).not.toContain("<details>")
    // The banner sits above the read-only body, not after it.
    const banner = container.querySelector('[data-editor-degraded="true"]')
    expect(banner).toBeTruthy()
    expect(banner!.compareDocumentPosition(rootEl!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it("classifies dropped unknown blocks and stripped unknown fields in the read-only banner", async () => {
    const source: MatterIssueSource = {
      ...createSampleIssueSource(),
      getForEditor: () => Promise.resolve({
        id: "ISS-1",
        md: "正文",
        blocksJson: JSON.stringify({
          blocksVersion: 1,
          blocks: [
            { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "说明" }], schemaVersion: 2 },
            { id: "u1", rev: 1, type: "futureWidget", payload: 1 },
            { id: "d1", rev: 1, type: "divider" },
          ],
        }),
        contentRev: 1,
      }),
    }
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    try {
      await act(async () => {
        root.render(<IssueBodyEditor source={source} issueId="ISS-1" md="正文" t={t} onSaved={() => undefined} />)
      })
      await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 30) }) })
      const banner = container.querySelector('[data-editor-degraded="true"]')
      expect(banner?.textContent).toContain("只读")
      expect(banner?.textContent).toContain("有 1 个块来自更新版本，已隐藏")
      expect(banner?.textContent).toContain("有 1 处字段来自更新版本，已忽略")
      expect(banner?.textContent).not.toContain("暂不支持编辑")
      // The parsed known blocks stay visible; the dropped unknown block does not.
      expect(container.querySelector('[data-matter-readonly-blocks=""]')).toBeTruthy()
      expect(container.textContent).toContain("说明")
      expect(container.querySelector(".bn-editor")).toBeNull()
      expect(container.querySelector('[role="alert"]')).toBeNull()
      expect(warning).toHaveBeenCalled()
    } finally {
      warning.mockRestore()
    }
  })

  it("reports stripped unknown fields alone (no unsupported type) with the field classification", async () => {
    const source: MatterIssueSource = {
      ...createSampleIssueSource(),
      getForEditor: () => Promise.resolve({
        id: "ISS-1",
        md: "",
        blocksJson: JSON.stringify([
          { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "普通段落" }] },
          { id: "co1", rev: 1, type: "callout", tone: "info", icon: "🔥", inline: [{ type: "text", text: "带未知字段" }] },
        ]),
        contentRev: 1,
      }),
    }
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    try {
      await act(async () => {
        root.render(<IssueBodyEditor source={source} issueId="ISS-1" md="" t={t} onSaved={() => undefined} />)
      })
      await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 30) }) })
      const banner = container.querySelector('[data-editor-degraded="true"]')
      expect(banner?.textContent).toContain("有 1 处字段来自更新版本，已忽略")
      expect(banner?.textContent).not.toContain("暂不支持编辑")
      // Stripped fields still render the known callout block read-only.
      expect(container.querySelector('[data-tone="info"]')?.textContent).toContain("带未知字段")
    } finally {
      warning.mockRestore()
    }
  })

  it("shows the degradation banner with the same classification for document and issue modes", async () => {
    const blocksJson = JSON.stringify([
      { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "普通段落" }] },
      { id: "m1", rev: 1, type: "mermaid", code: "graph TD" },
    ])
    const source = createSampleIssueSource()
    source.getForEditor = () => Promise.resolve({ id: "ISS-1", md: "", blocksJson, contentRev: 1 })
    source.getDocumentForEditor = () => Promise.resolve({ id: "DOC-1", md: "", blocksJson, contentRev: 1 })
    await act(async () => {
      root.render(<IssueBodyEditor source={source} issueId="ISS-1" md="" t={t} onSaved={() => undefined} />)
    })
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 30) }) })
    const issueBanner = container.querySelector('[data-editor-degraded="true"]')?.textContent ?? ""
    expect(issueBanner).toContain("本页含暂不支持编辑的块（mermaid），已切换为只读")
    expect(container.querySelector('[data-matter-readonly-blocks=""]')).toBeTruthy()
    await act(async () => {
      root.render(<IssueBodyEditor source={source} documentId="DOC-1" md="" t={t} onDocumentSaved={() => undefined} />)
    })
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 30) }) })
    expect(container.querySelector('[data-editor-degraded="true"]')?.textContent).toBe(issueBanner)
    expect(container.querySelector('[data-matter-readonly-blocks=""]')).toBeTruthy()
  })

  it("classifies a body whose envelope only declares a newer blocks version", async () => {
    const source: MatterIssueSource = {
      ...createSampleIssueSource(),
      getForEditor: () => Promise.resolve({
        id: "ISS-1",
        md: "",
        blocksJson: JSON.stringify({
          blocksVersion: 2,
          blocks: [{ id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "正文" }] }],
        }),
        contentRev: 1,
      }),
    }
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    try {
      await act(async () => {
        root.render(<IssueBodyEditor source={source} issueId="ISS-1" md="" t={t} onSaved={() => undefined} />)
      })
      await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 30) }) })
      expect(container.querySelector('[data-editor-degraded="true"]')?.textContent).toContain("更新版本的格式保存")
      expect(container.querySelector(".bn-editor")).toBeNull()
    } finally {
      warning.mockRestore()
    }
  })

  it("mounts the editable editor for a table-bearing body and saves the table", async () => {
    const source = createSampleIssueSource()
    const updates: { readonly blocksJson?: string; readonly baseContentRev?: number }[] = []
    source.getForEditor = () => Promise.resolve({
      id: "ISS-1",
      md: "",
      blocksJson: JSON.stringify([
        { id: "t1", rev: 1, type: "table", rows: [["列一", "列二"], ["甲", "乙"]] },
        { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "说明" }] },
      ]),
      contentRev: 1,
    })
    source.updateContent = (request) => {
      updates.push({ blocksJson: request.blocksJson, baseContentRev: request.baseContentRev })
      return Promise.resolve({ ...detail().issue, contentRev: 2 })
    }
    await act(async () => {
      root.render(<IssueBodyEditor source={source} issueId="ISS-1" md="" t={t} onSaved={() => undefined} />)
    })
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 30) }) })
    expect(container.textContent).not.toContain("暂不支持编辑")
    expect(container.querySelector(".bn-editor")).toBeTruthy()
    expect(container.querySelector("table")).toBeTruthy()
    type EditorHost = HTMLElement & {
      editor?: {
        editorView?: {
          dispatch: (tr: unknown) => void
          posAtDOM: (node: Node, offset: number) => number
          state: { tr: { insertText: (text: string, pos: number) => unknown } }
        }
      }
    }
    const editable = container.querySelector<EditorHost>(".tiptap.ProseMirror")
    const view = editable?.editor?.editorView
    expect(view).toBeTruthy()
    const cell = container.querySelector("th") as HTMLElement
    await act(async () => {
      view!.dispatch(view!.state.tr.insertText("改", view!.posAtDOM(cell, 0) + 1))
      await new Promise((resolve) => { setTimeout(resolve, 30) })
    })
    await act(async () => {
      const section = container.querySelector('[data-matter-body-editor="inline"]') as HTMLElement
      section.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: document.body }))
      await new Promise((resolve) => { setTimeout(resolve, 30) })
    })
    expect(updates).toHaveLength(1)
    const saved = JSON.parse(updates[0]!.blocksJson ?? "[]") as { readonly type: string; readonly rows?: string[][] }[]
    const table = saved.find((block) => block.type === "table")
    expect(table?.rows?.[0]).toEqual(["改列一", "列二"])
  })

  it("mounts the editable editor for a callout-bearing body and saves the callout tone", async () => {
    const source = createSampleIssueSource()
    const updates: { readonly blocksJson?: string; readonly baseContentRev?: number }[] = []
    source.getForEditor = () => Promise.resolve({
      id: "ISS-1",
      md: "",
      blocksJson: JSON.stringify([
        { id: "co1", rev: 1, type: "callout", tone: "warn", inline: [{ type: "text", text: "注意" }] },
        { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "说明" }] },
      ]),
      contentRev: 1,
    })
    source.updateContent = (request) => {
      updates.push({ blocksJson: request.blocksJson, baseContentRev: request.baseContentRev })
      return Promise.resolve({ ...detail().issue, contentRev: 2 })
    }
    await act(async () => {
      root.render(<IssueBodyEditor source={source} issueId="ISS-1" md="" t={t} onSaved={() => undefined} />)
    })
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 30) }) })
    expect(container.textContent).not.toContain("暂不支持编辑")
    expect(container.querySelector(".bn-editor")).toBeTruthy()
    expect(container.querySelector("[data-tone]")).toBeTruthy()
    const toneTrigger = container.querySelector<HTMLButtonElement>("[data-callout-tone-trigger]")
    expect(toneTrigger).toBeTruthy()
    await act(async () => {
      toneTrigger!.click()
      await new Promise((resolve) => { setTimeout(resolve, 20) })
    })
    const toneButtons = Array.from(container.querySelectorAll('[data-callout-tone-menu] button'))
    const successButton = toneButtons.find((button) => button.getAttribute("aria-label") === "成功")
    expect(successButton).toBeTruthy()
    await act(async () => {
      (successButton as HTMLButtonElement).click()
      await new Promise((resolve) => { setTimeout(resolve, 30) })
    })
    await act(async () => {
      const section = container.querySelector('[data-matter-body-editor="inline"]') as HTMLElement
      section.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: document.body }))
      await new Promise((resolve) => { setTimeout(resolve, 30) })
    })
    expect(updates.length).toBeGreaterThan(0)
    const saved = JSON.parse(updates.at(-1)!.blocksJson ?? "[]") as { readonly type: string; readonly tone?: string; readonly inline?: unknown }[]
    const callout = saved.find((block) => block.type === "callout")
    expect(callout).toMatchObject({ id: "co1", rev: 2, type: "callout", tone: "success" })
  })

  it("mounts the editable editor for a toggle-bearing body and saves the toggle", async () => {
    const source = createSampleIssueSource()
    const updates: { readonly blocksJson?: string; readonly baseContentRev?: number }[] = []
    source.getForEditor = () => Promise.resolve({
      id: "ISS-1",
      md: "",
      blocksJson: JSON.stringify([
        {
          id: "tg1", rev: 1, type: "toggle", title: "更多",
          children: [
            { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "子段落" }] },
            { id: "tg2", rev: 1, type: "toggle", title: "内层", children: [] },
          ],
        },
        { id: "p2", rev: 1, type: "paragraph", inline: [{ type: "text", text: "说明" }] },
      ]),
      contentRev: 1,
    })
    source.updateContent = (request) => {
      updates.push({ blocksJson: request.blocksJson, baseContentRev: request.baseContentRev })
      return Promise.resolve({ ...detail().issue, contentRev: 2 })
    }
    await act(async () => {
      root.render(<IssueBodyEditor source={source} issueId="ISS-1" md="" t={t} onSaved={() => undefined} />)
    })
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 30) }) })
    expect(container.textContent).not.toContain("暂不支持编辑")
    expect(container.querySelector(".bn-editor")).toBeTruthy()
    expect(container.querySelector(".bn-toggle-frame")).toBeTruthy()
    expect(container.textContent).toContain("更多")
    expect(container.textContent).toContain("子段落")
    expect(container.textContent).toContain("内层")
    type EditorHost = HTMLElement & {
      editor?: {
        editorView?: {
          dispatch: (tr: unknown) => void
          posAtDOM: (node: Node, offset: number) => number
          state: { tr: { insertText: (text: string, pos: number) => unknown } }
        }
      }
    }
    const editable = container.querySelector<EditorHost>(".tiptap.ProseMirror")
    const view = editable?.editor?.editorView
    expect(view).toBeTruthy()
    const title = container.querySelector(".bn-toggle-slot .bn-inline-content") as HTMLElement
    expect(title).toBeTruthy()
    await act(async () => {
      view!.dispatch(view!.state.tr.insertText("改", view!.posAtDOM(title, 0) + 2))
      await new Promise((resolve) => { setTimeout(resolve, 30) })
    })
    await act(async () => {
      const section = container.querySelector('[data-matter-body-editor="inline"]') as HTMLElement
      section.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: document.body }))
      await new Promise((resolve) => { setTimeout(resolve, 30) })
    })
    expect(updates.length).toBeGreaterThan(0)
    const saved = JSON.parse(updates.at(-1)!.blocksJson ?? "[]") as { readonly id?: string; readonly type: string; readonly title?: string; readonly rev?: number; readonly children?: { readonly type: string; readonly rev?: number }[] }[]
    const toggle = saved.find((block) => block.type === "toggle")
    expect(toggle).toMatchObject({ id: "tg1", rev: 2, type: "toggle", title: "更多改" })
    expect(toggle?.children?.map((child) => child.type)).toEqual(["paragraph", "toggle"])
    expect(saved.find((block) => block.id === "p2")).toMatchObject({ rev: 2 })
  })

  it("mounts the editable editor for a reference-bearing body and saves the edited ref", async () => {
    const source = createSampleIssueSource()
    const updates: { readonly blocksJson?: string; readonly baseContentRev?: number }[] = []
    source.getForEditor = () => Promise.resolve({
      id: "ISS-1",
      md: "",
      blocksJson: JSON.stringify([
        { id: "ir1", rev: 1, type: "issueRef", ref: "ISS-123" },
        { id: "dr1", rev: 1, type: "docRef", ref: "DOC-456", preview: true },
        { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "说明" }] },
      ]),
      contentRev: 1,
    })
    source.updateContent = (request) => {
      updates.push({ blocksJson: request.blocksJson, baseContentRev: request.baseContentRev })
      return Promise.resolve({ ...detail().issue, contentRev: 2 })
    }
    await act(async () => {
      root.render(<IssueBodyEditor source={source} issueId="ISS-1" md="" t={t} onSaved={() => undefined} />)
    })
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 30) }) })
    expect(container.textContent).not.toContain("暂不支持编辑")
    expect(container.querySelector(".bn-editor")).toBeTruthy()
    expect(container.querySelector('[data-content-type="issueRef"]')).toBeTruthy()
    expect(container.querySelector('[data-content-type="docRef"]')).toBeTruthy()
    // The chip shows the ref; the input lives in the popover opened by clicking it.
    const chip = container.querySelector<HTMLButtonElement>('[data-content-type="issueRef"] [data-reference-chip]')
    expect(chip?.textContent).toContain("ISS-123")
    expect(container.querySelector('[data-content-type="issueRef"] input')).toBeNull()
    await act(async () => {
      chip!.click()
      await new Promise((resolve) => { setTimeout(resolve, 20) })
    })
    const input = container.querySelector<HTMLInputElement>('[data-content-type="issueRef"] [data-reference-popover] input')
    expect(input?.value).toBe("ISS-123")
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set
      setter?.call(input, "ISS-124")
      input?.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
      await new Promise((resolve) => { setTimeout(resolve, 30) })
    })
    await act(async () => {
      const section = container.querySelector('[data-matter-body-editor="inline"]') as HTMLElement
      section.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: document.body }))
      await new Promise((resolve) => { setTimeout(resolve, 30) })
    })
    expect(updates.length).toBeGreaterThan(0)
    const saved = JSON.parse(updates.at(-1)!.blocksJson ?? "[]") as { readonly id?: string; readonly type: string; readonly ref?: string; readonly preview?: boolean; readonly rev?: number }[]
    expect(saved.find((block) => block.id === "ir1")).toMatchObject({ id: "ir1", rev: 2, type: "issueRef", ref: "ISS-124" })
    expect(saved.find((block) => block.id === "dr1")).toMatchObject({ id: "dr1", rev: 2, type: "docRef", ref: "DOC-456", preview: true })
  })

  it("keeps a drifted body (versioned envelope with unknown field/type) read-only instead of erroring", async () => {
    const source: MatterIssueSource = {
      ...createSampleIssueSource(),
      getForEditor: () => Promise.resolve({
        id: "ISS-1",
        md: "正文",
        blocksJson: JSON.stringify({
          blocksVersion: 1,
          blocks: [
            { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "说明" }], schemaVersion: 2 },
            { id: "u1", rev: 1, type: "futureWidget", payload: 1 },
            { id: "d1", rev: 1, type: "divider" },
          ],
        }),
        contentRev: 1,
      }),
    }
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    try {
      await act(async () => {
        root.render(<IssueBodyEditor source={source} issueId="ISS-1" md="正文" t={t} onSaved={() => undefined} />)
      })
      await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 30) }) })
      const banner = container.querySelector('[data-editor-degraded="true"]')
      expect(banner?.textContent).toContain("有 1 个块来自更新版本，已隐藏")
      expect(banner?.textContent).toContain("有 1 处字段来自更新版本，已忽略")
      expect(container.textContent).toContain("说明")
      expect(container.querySelector(".bn-editor")).toBeNull()
      expect(container.querySelector('[role="alert"]')).toBeNull()
      expect(warning).toHaveBeenCalled()
    } finally {
      warning.mockRestore()
    }
  })

  it("still reports unsupported for a toggle containing an unsupported child", async () => {
    const source = createSampleIssueSource()
    source.getForEditor = () => Promise.resolve({
      id: "ISS-1",
      md: "",
      blocksJson: JSON.stringify([
        {
          id: "tg1", rev: 1, type: "toggle", title: "更多",
          children: [{ id: "m1", rev: 1, type: "mermaid", code: "flowchart LR" }],
        },
      ]),
      contentRev: 1,
    })
    await act(async () => {
      root.render(<IssueBodyEditor source={source} issueId="ISS-1" md="正文" t={t} onSaved={() => undefined} />)
    })
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 30) }) })
    expect(container.querySelector('[data-editor-degraded="true"]')?.textContent).toContain("mermaid")
    expect(container.querySelector('[data-matter-readonly-blocks=""] [data-readonly-unsupported="mermaid"]')).toBeTruthy()
    expect(container.querySelector(".bn-editor")).toBeNull()
  })

  describe("empty reference drafts", () => {
    type CachedEditor = {
      readonly document: readonly { readonly id: string }[]
      insertBlocks: (blocks: unknown[], reference: string, position: "after") => void
    }

    /** Reach the BlockNote editor behind the rendered ProseMirror DOM. */
    function cachedEditor(): CachedEditor {
      const el = container.querySelector(".tiptap.ProseMirror") as (HTMLElement & {
        editor?: { state?: { schema?: { cached?: { blockNoteEditor?: CachedEditor } } } }
      }) | null
      const bn = el?.editor?.state?.schema?.cached?.blockNoteEditor
      expect(bn).toBeTruthy()
      return bn!
    }

    /** Flush the debounced autosave through the section blur handler. */
    async function blurSection(): Promise<void> {
      const section = container.querySelector('[data-matter-body-editor="inline"]') as HTMLElement | null
      expect(section).toBeTruthy()
      await act(async () => {
        section!.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: document.body }))
        await new Promise((resolve) => { setTimeout(resolve, 40) })
      })
    }

    /** Mount the issue editor with a source that records saved snapshots. */
    async function mount(body?: string): Promise<{ readonly updates: string[] }> {
      const source = createSampleIssueSource()
      const updates: string[] = []
      const original = source.updateContent
      source.updateContent = (request) => {
        updates.push(request.blocksJson ?? "[]")
        return original!.call(source, request)
      }
      if (body !== undefined) {
        source.getForEditor = () => Promise.resolve({ id: "ISS-1", md: "", blocksJson: body, contentRev: 1 })
      }
      await act(async () => {
        root.render(<IssueBodyEditor source={source} issueId={body === undefined ? "ISS-18" : "ISS-1"} md="正文" t={t} onSaved={() => undefined} />)
      })
      await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 30) }) })
      expect(container.querySelector(".bn-editor")).toBeTruthy()
      return { updates }
    }

    it("marks an empty reference card aria-invalid with a visible unsaved hint", async () => {
      await mount()
      await act(async () => {
        cachedEditor().insertBlocks([{ type: "issueRef", props: { ref: "" } }], cachedEditor().document[0]!.id, "after")
        await new Promise((resolve) => { setTimeout(resolve, 30) })
      })
      const card = container.querySelector('[data-content-type="issueRef"] [data-empty="true"]')
      expect(card).toBeTruthy()
      const chip = card?.querySelector<HTMLButtonElement>("[data-reference-chip]")
      expect(chip?.getAttribute("aria-invalid")).toBe("true")
      expect(chip?.textContent).toContain("引用工单")
      await act(async () => {
        chip!.click()
        await new Promise((resolve) => { setTimeout(resolve, 20) })
      })
      const input = card?.querySelector<HTMLInputElement>("[data-reference-popover] input")
      expect(input?.getAttribute("aria-invalid")).toBe("true")
      expect(card?.querySelector("[data-reference-empty-hint]")?.textContent).toBe(t("referenceEmptyHint"))
      expect(card?.textContent).toContain("未填写编号，不会保存")
    })

    it("reports dropped empty references after a save instead of dropping them silently", async () => {
      const { updates } = await mount()
      await act(async () => {
        cachedEditor().insertBlocks([{ type: "docRef", props: { ref: "" } }], cachedEditor().document[0]!.id, "after")
        await new Promise((resolve) => { setTimeout(resolve, 30) })
      })
      // Before a save the status bar is not shown: the card hint already says it.
      expect(container.querySelector('[data-editor-empty-refs]')).toBeNull()
      await blurSection()
      expect(updates.length).toBeGreaterThan(0)
      const saved = JSON.parse(updates.at(-1) ?? "[]") as { readonly type: string }[]
      expect(saved.some((block) => block.type === "docRef")).toBe(false)
      const bar = container.querySelector('[data-editor-empty-refs]')
      expect(bar?.getAttribute("role")).toBe("status")
      expect(bar?.textContent).toContain("1 个引用块未填写编号，未保存")
    })

    it("counts both empty issueRef and docRef drafts and clears the bar once the ref is filled and saved", async () => {
      const { updates } = await mount()
      await act(async () => {
        const bn = cachedEditor()
        bn.insertBlocks([{ type: "issueRef", props: { ref: "" } }], bn.document[0]!.id, "after")
        await new Promise((resolve) => { setTimeout(resolve, 30) })
      })
      await act(async () => {
        const bn = cachedEditor()
        bn.insertBlocks([{ type: "docRef", props: { ref: "" } }], bn.document[0]!.id, "after")
        await new Promise((resolve) => { setTimeout(resolve, 30) })
      })
      await blurSection()
      expect(container.querySelector('[data-editor-empty-refs]')?.textContent).toContain("2 个引用块未填写编号，未保存")

      // Fill both refs through the popover inputs (open one chip at a time, commit on Enter).
      const fillRef = async (kind: "issueRef" | "docRef", value: string): Promise<void> => {
        const chip = container.querySelector<HTMLButtonElement>(`[data-content-type="${kind}"] [data-reference-chip]`)
        expect(chip).toBeTruthy()
        await act(async () => {
          chip!.click()
          await new Promise((resolve) => { setTimeout(resolve, 20) })
        })
        const input = container.querySelector<HTMLInputElement>(`[data-content-type="${kind}"] [data-reference-popover] input`)
        expect(input).toBeTruthy()
        await act(async () => {
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set
          setter?.call(input, value)
          input!.dispatchEvent(new Event("input", { bubbles: true }))
          input!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
          await new Promise((resolve) => { setTimeout(resolve, 30) })
        })
      }
      await fillRef("issueRef", "ISS-123")
      await fillRef("docRef", "DOC-456")
      await blurSection()
      const saved = JSON.parse(updates.at(-1) ?? "[]") as { readonly type: string; readonly ref?: string }[]
      expect(saved.find((block) => block.type === "issueRef")?.ref).toBe("ISS-123")
      expect(saved.find((block) => block.type === "docRef")?.ref).toBe("DOC-456")
      expect(container.querySelector('[data-editor-empty-refs]')).toBeNull()
      expect(container.querySelector('[data-empty="true"]')).toBeNull()
    })

    it("uses the English unsaved copy when the editor locale is English", async () => {
      const en = createTranslator(enDictionary)
      const source = createSampleIssueSource()
      await act(async () => {
        root.render(<IssueBodyEditor source={source} issueId="ISS-18" md="正文" t={en} onSaved={() => undefined} />)
      })
      await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 30) }) })
      await act(async () => {
        cachedEditor().insertBlocks([{ type: "issueRef", props: { ref: "" } }], cachedEditor().document[0]!.id, "after")
        await new Promise((resolve) => { setTimeout(resolve, 30) })
      })
      const card = container.querySelector('[data-content-type="issueRef"] [data-empty="true"]')
      expect(card?.querySelector("[data-reference-chip]")?.textContent).toContain("Reference work item")
      await act(async () => {
        card?.querySelector<HTMLButtonElement>("[data-reference-chip]")!.click()
        await new Promise((resolve) => { setTimeout(resolve, 20) })
      })
      expect(card?.querySelector("[data-reference-empty-hint]")?.textContent).toBe("No id — won’t be saved")
      await blurSection()
      expect(container.querySelector('[data-editor-empty-refs]')?.textContent).toContain("1 reference block(s) have no id and were not saved")
    })
  })

  it("shows the classified read-only view when a live update delivers a drifted tree", async () => {
    let listener: ((change: { readonly kind: "issue"; readonly id: string }) => void) | undefined
    const driftedJson = JSON.stringify({
      blocks: [
        { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "服务端正文" }], schemaVersion: 2 },
        { id: "m1", rev: 1, type: "mermaid", code: "graph TD" },
      ],
    })
    const source: MatterIssueSource = {
      ...createSampleIssueSource(),
      getForEditor: () => Promise.resolve({
        id: "ISS-1",
        md: "",
        blocksJson: JSON.stringify([{ id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "原始正文" }] }]),
        contentRev: 1,
      }),
      subscribeChanges: (next) => {
        listener = next as typeof listener
        return () => { listener = undefined }
      },
    }
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    try {
      await act(async () => {
        root.render(<IssueBodyEditor source={source} issueId="ISS-1" md="" t={t} onSaved={() => undefined} />)
      })
      await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 30) }) })
      // The live payload drifts and is not editable; the adopt path degrades
      // with the parsed tree and classification instead of the Markdown projection.
      source.getForEditor = () => Promise.resolve({ id: "ISS-1", md: "", blocksJson: driftedJson, contentRev: 2 })
      await act(async () => {
        listener?.({ kind: "issue", id: "ISS-1" })
        await new Promise((resolve) => { setTimeout(resolve, 40) })
      })
      const banner = container.querySelector('[data-editor-degraded="true"]')
      expect(banner).toBeTruthy()
      expect(banner?.textContent).toContain("mermaid")
      expect(banner?.textContent).toContain("有 1 处字段来自更新版本，已忽略")
      expect(container.querySelector('[data-matter-readonly-blocks=""] [data-readonly-unsupported="mermaid"]')).toBeTruthy()
      expect(container.textContent).toContain("服务端正文")
      expect(container.querySelector(".bn-editor")).toBeNull()
    } finally {
      warning.mockRestore()
    }
  })

  it("renders the BlockNote editor inline in the detail without manual save controls", async () => {
    await act(async () => {
      root.render(<IssueDetailView source={createSampleIssueSource()} t={t} issueId="ISS-18" />)
    })
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(container.querySelector("[data-matter-body-editor=inline]")).toBeTruthy()
    const bodyBlock = container.querySelector('[data-detail-block="body"]')
    expect(bodyBlock?.querySelector('hr[data-detail-block-divider="body"]')).toBeTruthy()
    expect(bodyBlock?.querySelector('[data-detail-block-head="body"]')).toBeNull()
    expect(container.querySelector(".bn-editor")).toBeTruthy()
    const buttons = Array.from(container.querySelectorAll("button")).map((button) => button.textContent?.trim() ?? "")
    expect(buttons.some((text) => text.includes("编辑正文"))).toBe(false)
    expect(buttons.some((text) => text === "保存" || text === "取消")).toBe(false)
  })

  describe("autosave lifecycle", () => {
    /** Flush the real editor view so BlockNote emits an onChange from keyboard input. */
    async function enterInEditor(): Promise<void> {
      const editable = container.querySelector(".tiptap.ProseMirror") as HTMLElement | null
      expect(editable).toBeTruthy()
      await act(async () => {
        editable!.focus()
        editable!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true, cancelable: true }))
        await new Promise((resolve) => { setTimeout(resolve, 20) })
      })
    }

    async function mountReady(onSaved: (issue: IssueDetailDto["issue"]) => void, updateContent: MatterIssueSource["updateContent"]): Promise<void> {
      installEditorGeometry()
      const source = createSampleIssueSource()
      source.updateContent = updateContent
      await act(async () => {
        root.render(<IssueBodyEditor source={source} issueId="ISS-18" md="正文" t={t} onSaved={onSaved} />)
      })
      await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 30) }) })
      expect(container.querySelector(".tiptap.ProseMirror")).toBeTruthy()
    }

    it("flushes an edit queued on unmount and ignores the late acknowledgement", async () => {
      const saved: string[] = []
      const updates: { readonly issueId: string; readonly baseContentRev: number }[] = []
      let acknowledge: ((issue: IssueDetailDto["issue"]) => void) | undefined
      await mountReady((issue) => { saved.push(issue.id) }, (request) => {
        updates.push({ issueId: request.issueId, baseContentRev: request.baseContentRev ?? 0 })
        return new Promise((resolve) => { acknowledge = (issue) => { resolve(issue) } })
      })
      await enterInEditor()
      expect(updates).toEqual([])
      await act(async () => { root.unmount() })
      expect(updates).toEqual([{ issueId: "ISS-18", baseContentRev: 1 }])
      const finish = acknowledge
      expect(finish).toBeDefined()
      await act(async () => { finish!(detail().issue) })
      expect(saved).toEqual([])
      root = createRoot(container)
    })

    it("chains edits made during an in-flight save after unmount without notifying the old owner", async () => {
      const saved: string[] = []
      const updates: { readonly baseContentRev: number; readonly count: number }[] = []
      const acknowledgements: ((issue: IssueDetailDto["issue"]) => void)[] = []
      await mountReady((issue) => { saved.push(issue.id) }, (request) => {
        updates.push({ baseContentRev: request.baseContentRev ?? 0, count: JSON.parse(request.blocksJson ?? "[]").length })
        return new Promise((resolve) => { acknowledgements.push((issue) => { resolve(issue) }) })
      })
      await enterInEditor()
      await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 850) }) })
      expect(updates).toHaveLength(1)
      expect(acknowledgements).toHaveLength(1)
      await enterInEditor()
      expect(updates).toHaveLength(1)
      await act(async () => { root.unmount() })
      expect(updates).toHaveLength(1)
      const first = acknowledgements[0]
      expect(first).toBeDefined()
      await act(async () => { first!({ ...detail().issue, contentRev: 2 }) })
      expect(updates).toHaveLength(2)
      expect(updates[1]).toMatchObject({ baseContentRev: 2 })
      expect(updates[1]!.count).toBeGreaterThan(updates[0]!.count)
      expect(acknowledgements).toHaveLength(2)
      await act(async () => { acknowledgements[1]!({ ...detail().issue, contentRev: 3 }) })
      expect(updates).toHaveLength(2)
      expect(saved).toEqual([])
      root = createRoot(container)
    })

    /** Blur the editor section so a queued save flushes without waiting for the debounce. */
    async function blurEditor(): Promise<void> {
      const section = container.querySelector('[data-matter-body-editor="inline"]') as HTMLElement | null
      expect(section).toBeTruthy()
      await act(async () => {
        section!.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: document.body }))
        await new Promise((resolve) => { setTimeout(resolve, 30) })
      })
    }

    it("shows the conflict reload prompt without a retry button when a save conflicts", async () => {
      await mountReady(() => undefined, () =>
        Promise.reject(Object.assign(new Error("issue/conflict: stale contentRevision"), { code: "issue/conflict" })))
      await enterInEditor()
      await blurEditor()
      const alert = container.querySelector('[role="alert"]')
      expect(alert?.textContent).toContain(t("editorConflictReload"))
      const actions = Array.from(alert?.querySelectorAll("button") ?? []).map(button => button.textContent?.trim() ?? "")
      expect(actions).not.toContain(t("retry"))
      expect(actions).toContain(t("editorReload"))
    })

    it("keeps retry and reload for non-conflict save failures", async () => {
      await mountReady(() => undefined, () => Promise.reject(new Error("network offline")))
      await enterInEditor()
      await blurEditor()
      const alert = container.querySelector('[role="alert"]')
      expect(alert?.textContent).toContain(t("editorSaveFailed"))
      expect(alert?.textContent).toContain("network offline")
      expect(alert?.textContent).not.toContain(t("editorConflictReload"))
      const actions = Array.from(alert?.querySelectorAll("button") ?? []).map(button => button.textContent?.trim() ?? "")
      expect(actions).toContain(t("retry"))
      expect(actions).toContain(t("editorReload"))
    })
  })
})
