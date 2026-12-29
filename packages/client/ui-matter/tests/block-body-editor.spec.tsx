// @vitest-environment jsdom
import { act } from "react"
import type { ReactElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { parseBlockArray, type Block } from "@matter/blocks"
import { BlockBodyEditor } from "../src/client/editor/BlockBodyEditor.tsx"
import { bootBodyEditor, readBodyEditor } from "../src/client/editor/editor.ts"
import { anchorText, AnnotationProvider, useAnnotationControls } from "../src/client/editor/annotation.tsx"
import { setAnnotationSessionBridge } from "../src/client/editor/annotation-session.ts"
import { installDomShims } from "./dom-env.ts"

const STYLE_REGISTRY = Symbol.for("@matter/ui-matter/editor-styles")

/** Minimal ProseMirror node shape the editor probes walk. */
interface ProbeNode {
  readonly isText?: boolean
  readonly text?: string
  readonly type: { readonly name: string }
  readonly childCount: number
  readonly marks?: readonly { readonly type: { readonly name: string } }[]
}

/** Minimal ProseMirror state shape the editor probes read. */
interface ProbeState {
  readonly doc: {
    readonly descendants: (fn: (node: ProbeNode, pos: number) => void) => void
    readonly resolve: (pos: number) => unknown
  }
  readonly tr: { readonly setSelection: (selection: unknown) => unknown }
  readonly selection: { readonly constructor: { near: (pos: unknown) => unknown } }
}

/** Minimal BlockNote/ProseMirror editor shape the editor probes drive. */
interface ProbeEditor {
  readonly view: {
    readonly state: ProbeState
    readonly dispatch: (tr: unknown) => void
  }
}

/** Read the BlockNote editor attached to the rendered ProseMirror host element. */
function probeEditorOf(container: HTMLElement): ProbeEditor {
  const editable = container.querySelector<HTMLElement & { editor?: ProbeEditor }>(".tiptap.ProseMirror")
  const editor = editable?.editor
  expect(editor).toBeTruthy()
  return editor!
}

/** Place the ProseMirror selection on the text node equal to `text` (near its start). */
function selectProbeText(editor: ProbeEditor, text: string): void {
  let pos = -1
  editor.view.state.doc.descendants((node, p) => {
    if (node.isText === true && node.text === text) pos = p
  })
  expect(pos).toBeGreaterThanOrEqual(0)
  const selection = editor.view.state.selection.constructor.near(editor.view.state.doc.resolve(pos + 1))
  editor.view.dispatch(editor.view.state.tr.setSelection(selection))
}

/** JSON mark names on the text node equal to `text`. */
function marksOfProbeText(editor: ProbeEditor, text: string): string {
  let out = ""
  editor.view.state.doc.descendants((node) => {
    if (node.isText === true && node.text === text) out = JSON.stringify((node.marks ?? []).map((mark) => mark.type.name))
  })
  return out
}

/** Drop the shared style ownership registry between isolated tests. */
function clearStyleRegistry(): void {
  delete (globalThis as unknown as Record<symbol, unknown>)[STYLE_REGISTRY]
}

/** Parse a valid host block list for editor props. */
function hostBlocks(raw: unknown[]): readonly Block[] {
  return parseBlockArray(raw)
}

/** Host blocks covering the editable prose subset. */
function sampleBlocks(): readonly Block[] {
  return hostBlocks([
    {
      id: "p1", rev: 1, type: "paragraph",
      inline: [{ type: "text", text: "第一段", marks: [{ type: "bold" }] }],
    },
    {
      id: "h1", rev: 1, type: "heading", level: 2,
      inline: [{ type: "text", text: "标题" }],
    },
    { id: "t1", rev: 1, type: "todo", checked: false, inline: [{ type: "text", text: "待办" }] },
    {
      id: "u1", rev: 1, type: "bulletList",
      items: [[{ type: "text", text: "项目" }]],
    },
    { id: "d1", rev: 1, type: "divider" },
    { id: "c1", rev: 1, type: "code", code: "const a = 1", language: "ts" },
    { id: "i1", rev: 1, type: "image", url: "https://example.test/a.png", caption: "图" },
    { id: "ir1", rev: 1, type: "issueRef", ref: "ISS-123" },
    { id: "dr1", rev: 1, type: "docRef", ref: "DOC-456", preview: false },
  ])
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
  clearStyleRegistry()
  document.head.innerHTML = ""
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  document.body.removeAttribute("data-ds-dark-theme")
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  clearStyleRegistry()
  document.head.innerHTML = ""
  document.body.removeAttribute("data-ds-dark-theme")
})

describe("BlockBodyEditor", () => {
  it("renders non-editable host blocks read-only instead of throwing", async () => {
    const onChange = vi.fn()
    const blocks = hostBlocks([
      { id: "t1", rev: 1, type: "table", rows: [["列一", "列二"], ["甲", "乙"]] },
      { id: "c1", rev: 1, type: "callout", inline: [{ type: "text", text: "提示内容" }], tone: "info" },
      { id: "m1", rev: 1, type: "mermaid", code: "graph TD" },
      { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "说明" }] },
    ])
    await act(async () => {
      root.render(<BlockBodyEditor blocks={blocks} onChange={onChange} ariaLabel="正文" />)
    })
    const fallback = container.querySelector('[data-matter-readonly-blocks=""]')
    expect(fallback).toBeTruthy()
    expect(fallback?.getAttribute("aria-label")).toBe("正文")
    expect(container.querySelector(".bn-editor")).toBeNull()
    expect(container.querySelector("table")).toBeTruthy()
    expect(container.querySelector('[data-tone="info"]')).toBeTruthy()
    expect(container.querySelector('[data-readonly-unsupported="mermaid"]')).toBeTruthy()
    expect(container.textContent).toContain("提示内容")
    expect(container.textContent).toContain("说明")
    expect(onChange).not.toHaveBeenCalled()
  })

  it("renders a callout-bearing document read-only when another block is unsupported", async () => {
    const blocks = hostBlocks([
      { id: "co1", rev: 1, type: "callout", inline: [{ type: "text", text: "警告内容" }], tone: "warn" },
      { id: "m1", rev: 1, type: "mermaid", code: "graph TD" },
    ])
    await act(async () => {
      root.render(<BlockBodyEditor blocks={blocks} onChange={() => undefined} />)
    })
    const note = container.querySelector('[data-matter-readonly-blocks=""] [data-tone="warn"]')
    expect(note).toBeTruthy()
    expect(note?.textContent).toContain("警告内容")
  })

  it("mounts the editable editor for toggle-bearing host blocks including nested children", async () => {
    const onChange = vi.fn()
    const blocks = hostBlocks([
      {
        id: "tg1", rev: 1, type: "toggle", title: "更多",
        children: [
          { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "子段落" }] },
          { id: "tg2", rev: 1, type: "toggle", title: "内层", children: [] },
        ],
      },
      { id: "p2", rev: 1, type: "paragraph", inline: [{ type: "text", text: "说明" }] },
    ])
    await act(async () => {
      root.render(<BlockBodyEditor blocks={blocks} onChange={onChange} />)
    })
    expect(container.querySelector(".bn-editor")).toBeTruthy()
    expect(container.querySelector('[data-matter-readonly-blocks=""]')).toBeNull()
    expect(container.textContent).toContain("更多")
    expect(container.textContent).toContain("子段落")
    expect(container.textContent).toContain("内层")
    expect(onChange).not.toHaveBeenCalled()
  })

  it("renders toggle-bearing host blocks read-only when a nested child is unsupported", async () => {
    const blocks = hostBlocks([
      {
        id: "tg1", rev: 1, type: "toggle", title: "更多",
        children: [{ id: "m1", rev: 1, type: "mermaid", code: "graph TD" }],
      },
    ])
    await act(async () => {
      root.render(<BlockBodyEditor blocks={blocks} onChange={() => undefined} />)
    })
    expect(container.querySelector(".bn-editor")).toBeNull()
    const containerEl = container.querySelector('[data-readonly-container="toggle"]')
    expect(containerEl).toBeTruthy()
    expect(containerEl?.textContent).toContain("更多")
    expect(container.querySelector('[data-readonly-unsupported="mermaid"]')?.textContent).toContain("graph TD")
  })

  it("renders a tone-less callout as info, hides the tone picker until opened, and emits no change without edits", async () => {
    const onChange = vi.fn()
    const blocks = hostBlocks([
      { id: "co1", rev: 1, type: "callout", inline: [{ type: "text", text: "无语气" }] },
    ])
    await act(async () => {
      root.render(<BlockBodyEditor blocks={blocks} onChange={onChange} locale="en" />)
    })
    expect(container.querySelector(".bn-editor")).toBeTruthy()
    const card = container.querySelector("[data-tone]")
    expect(card?.getAttribute("data-tone")).toBe("info")
    // The tone picker is no longer a permanent 4-button row: only the current-tone trigger shows at rest.
    expect(container.querySelector('[data-callout-tone-menu]')).toBeNull()
    const trigger = container.querySelector<HTMLButtonElement>("[data-callout-tone-trigger]")
    expect(trigger?.getAttribute("aria-label")).toBe("Callout tone: Info")
    expect(container.querySelectorAll('[data-callout-tone-menu] [aria-pressed="true"]')).toHaveLength(0)
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 30) }) })
    expect(onChange).not.toHaveBeenCalled()
  })

  it("mounts the editable editor for callout-bearing host blocks and saves the callout", async () => {
    const onChange = vi.fn()
    const blocks = hostBlocks([
      { id: "co1", rev: 1, type: "callout", inline: [{ type: "text", text: "提示内容" }], tone: "warn" },
      { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "说明" }] },
    ])
    await act(async () => {
      root.render(<BlockBodyEditor blocks={blocks} onChange={onChange} />)
    })
    expect(container.querySelector(".bn-editor")).toBeTruthy()
    expect(container.querySelector("[data-tone]")).toBeTruthy()
    expect(container.textContent).toContain("提示内容")
    // The tone choices live behind the trigger: open the picker, then pick "错误".
    const trigger = container.querySelector<HTMLButtonElement>("[data-callout-tone-trigger]")
    expect(trigger).toBeTruthy()
    await act(async () => {
      trigger!.click()
      await new Promise((resolve) => { setTimeout(resolve, 30) })
    })
    const toneButtons = container.querySelectorAll('[data-callout-tone-menu] button')
    expect(toneButtons).toHaveLength(4)
    const errorButton = Array.from(toneButtons).find((button) => button.getAttribute("aria-label")?.includes("错误") || button.getAttribute("title") === "Error")
    expect(errorButton).toBeTruthy()
    await act(async () => {
      (errorButton as HTMLButtonElement).click()
      await new Promise((resolve) => { setTimeout(resolve, 30) })
    })
    expect(onChange).toHaveBeenCalled()
    const emitted = onChange.mock.calls.at(-1)?.[0] as readonly Block[]
    const callout = emitted.find((block) => block.type === "callout")
    expect(callout).toMatchObject({ id: "co1", type: "callout", tone: "error" })
  })

  it("mounts the editable editor for issueRef- and docRef-bearing host blocks and saves ref and preview edits", async () => {
    const onChange = vi.fn()
    const blocks = hostBlocks([
      { id: "ir1", rev: 1, type: "issueRef", ref: "ISS-123" },
      { id: "dr1", rev: 2, type: "docRef", ref: "DOC-456", preview: true },
      { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "说明" }] },
    ])
    await act(async () => {
      root.render(<BlockBodyEditor blocks={blocks} onChange={onChange} locale="zh" />)
    })
    expect(container.querySelector(".bn-editor")).toBeTruthy()
    expect(container.querySelector('[data-matter-readonly-blocks=""]')).toBeNull()
    expect(container.querySelectorAll('[data-content-type="issueRef"]')).toHaveLength(1)
    expect(container.querySelectorAll('[data-content-type="docRef"]')).toHaveLength(1)
    // Chips show only the icon + ref at rest: no permanent input, badge or preview button.
    const issueChip = container.querySelector<HTMLButtonElement>('[data-content-type="issueRef"] [data-reference-chip]')
    const docChip = container.querySelector<HTMLButtonElement>('[data-content-type="docRef"] [data-reference-chip]')
    expect(issueChip?.textContent).toContain("ISS-123")
    expect(docChip?.textContent).toContain("DOC-456")
    expect(container.querySelectorAll('[data-content-type="issueRef"] input, [data-content-type="docRef"] input')).toHaveLength(0)
    expect(container.querySelectorAll('[data-reference-popover]')).toHaveLength(0)
    expect(issueChip?.getAttribute("title")).toContain("ISS-123")
    expect(onChange).not.toHaveBeenCalled()
    // Clicking the issueRef chip opens the popover editor; Enter commits the ref.
    await act(async () => {
      issueChip!.click()
      await new Promise((resolve) => { setTimeout(resolve, 20) })
    })
    const popoverInput = container.querySelector<HTMLInputElement>('[data-content-type="issueRef"] [data-reference-popover] input')
    expect(popoverInput?.value).toBe("ISS-123")
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set
      setter?.call(popoverInput, "ISS-999")
      popoverInput!.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await act(async () => {
      popoverInput!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
      await new Promise((resolve) => { setTimeout(resolve, 30) })
    })
    expect(onChange).toHaveBeenCalled()
    let emitted = onChange.mock.calls.at(-1)?.[0] as readonly Block[]
    const savedIssue = emitted.find((block) => block.type === "issueRef")
    expect(savedIssue).toMatchObject({ id: "ir1", rev: 2, type: "issueRef", ref: "ISS-999" })
    expect("preview" in (savedIssue as Record<string, unknown>)).toBe(false)
    expect(container.querySelector('[data-reference-popover]')).toBeNull()
    // Open the docRef popover and toggle the preview off there.
    await act(async () => {
      docChip!.click()
      await new Promise((resolve) => { setTimeout(resolve, 20) })
    })
    const previewButton = container.querySelector<HTMLButtonElement>('[data-content-type="docRef"] [data-reference-popover] button')
    expect(previewButton?.getAttribute("aria-pressed")).toBe("true")
    expect(previewButton?.getAttribute("aria-label")).toBe("隐藏预览卡片")
    await act(async () => {
      previewButton!.click()
      await new Promise((resolve) => { setTimeout(resolve, 30) })
    })
    emitted = onChange.mock.calls.at(-1)?.[0] as readonly Block[]
    const savedDoc = emitted.find((block) => block.type === "docRef")
    expect(savedDoc).toMatchObject({ id: "dr1", rev: 4, type: "docRef", ref: "DOC-456", preview: false })
    expect(container.querySelector<HTMLButtonElement>('[data-content-type="docRef"] [data-reference-popover] button')?.getAttribute("aria-pressed")).toBe("false")
    expect(container.querySelector<HTMLButtonElement>('[data-content-type="docRef"] [data-reference-popover] button')?.getAttribute("aria-label")).toBe("显示预览卡片")
    // Preview-off is visible on the chip itself, not only inside the popover.
    expect(container.querySelector('[data-content-type="docRef"] [data-preview="off"]')).toBeTruthy()
    expect(container.querySelector('[data-content-type="docRef"] [data-preview="off"] [data-reference-chip]')?.getAttribute("title")).toContain("预览关闭")
  })

  it("keeps reference blocks insertable, removable and copyable through BlockNote's full-HTML clipboard", async () => {
    installDomShims()
    const editor = bootBodyEditor([{ id: "p1", type: "paragraph", rich: [{ text: "段落", marks: [] }] }])
    editor.insertBlocks([{ type: "issueRef", props: { ref: "ISS-1", preview: true } }] as never, editor.document[0]!.id, "after")
    expect(editor.document.map((block) => block.type)).toEqual(["paragraph", "issueRef"])
    editor.insertBlocks([{ type: "docRef", props: { ref: "DOC-2", preview: false } }] as never, editor.document[1]!.id, "after")
    expect(editor.document.map((block) => block.type)).toEqual(["paragraph", "issueRef", "docRef"])
    const html = editor.blocksToFullHTML()
    expect(html).toContain('data-content-type="issueRef"')
    expect(html).toContain('data-ref="ISS-1"')
    expect(html).toContain('data-content-type="docRef"')
    const parsed = editor.tryParseHTMLToBlocks(html) as unknown as readonly {
      readonly type: string
      readonly props?: Readonly<Record<string, unknown>>
    }[]
    expect(parsed.map((block) => [block.type, block.props?.ref, block.props?.preview])).toEqual([
      ["paragraph", undefined, undefined],
      ["issueRef", "ISS-1", true],
      ["docRef", "DOC-2", false],
    ])
    // `content: "none"` blocks can also be deleted from the editor document.
    const inserted = editor.document.find((block) => block.type === "issueRef")!
    editor.removeBlocks([inserted.id])
    expect(editor.document.map((block) => block.type)).toEqual(["paragraph", "docRef"])
    expect(readBodyEditor(editor).map((block) => block.type)).toEqual(["paragraph", "docRef"])
  })

  it("marks a newly inserted empty reference draft with aria-invalid and the localized hint", async () => {
    const onChange = vi.fn()
    const blocks = hostBlocks([
      { id: "dr1", rev: 2, type: "docRef", ref: "DOC-456" },
    ])
    await act(async () => {
      root.render(<BlockBodyEditor blocks={blocks} onChange={onChange} locale="en" />)
    })
    type CachedEditor = {
      readonly document: readonly { readonly id: string }[]
      insertBlocks: (blocks: unknown[], reference: string, position: "after") => void
    }
    const el = container.querySelector(".tiptap.ProseMirror") as (HTMLElement & {
      editor?: { state?: { schema?: { cached?: { blockNoteEditor?: CachedEditor } } } }
    }) | null
    const bn = el?.editor?.state?.schema?.cached?.blockNoteEditor
    expect(bn).toBeTruthy()
    await act(async () => {
      bn!.insertBlocks([{ type: "issueRef", props: { ref: "" } }], bn!.document[0]!.id, "after")
      await new Promise((resolve) => { setTimeout(resolve, 30) })
    })
    const issueCard = container.querySelector('[data-content-type="issueRef"] [data-empty="true"]')
    expect(issueCard).toBeTruthy()
    const issueChip = issueCard?.querySelector<HTMLButtonElement>("[data-reference-chip]")
    expect(issueChip?.textContent).toContain("Reference work item")
    expect(issueChip?.getAttribute("aria-invalid")).toBe("true")
    // Opening the empty draft's popover shows the input + unsaved hint.
    await act(async () => {
      issueChip!.click()
      await new Promise((resolve) => { setTimeout(resolve, 20) })
    })
    expect(issueCard?.querySelector<HTMLInputElement>("[data-reference-popover] input")?.getAttribute("aria-invalid")).toBe("true")
    expect(issueCard?.querySelector("[data-reference-empty-hint]")?.textContent).toBe("No id — won’t be saved")
    // A filled chip stays clean.
    expect(container.querySelector('[data-content-type="docRef"] [data-empty]')).toBeNull()
    expect(container.querySelector('[data-content-type="docRef"] [data-reference-chip]')?.getAttribute("aria-invalid")).toBeNull()
    // The emitted host tree still omits the unfilled draft (host schema min(1)).
    const emitted = (onChange.mock.calls.at(-1)?.[0] ?? []) as readonly { readonly type: string }[]
    expect(emitted.some((block) => block.type === "issueRef")).toBe(false)
  })

  it("renders a reference-bearing document editable even when another reference sits next to prose", async () => {
    const onChange = vi.fn()
    const blocks = hostBlocks([
      { id: "dr1", rev: 1, type: "docRef", ref: "DOC-456", preview: false },
      { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "段落" }] },
    ])
    await act(async () => {
      root.render(<BlockBodyEditor blocks={blocks} onChange={onChange} locale="en" />)
    })
    expect(container.querySelector(".bn-editor")).toBeTruthy()
    const card = container.querySelector('[data-content-type="docRef"]')
    expect(card).toBeTruthy()
    const chip = card?.querySelector<HTMLButtonElement>("[data-reference-chip]")
    expect(chip?.textContent).toContain("DOC-456")
    expect(chip?.getAttribute("title")).toBe("Document DOC-456 (preview off)")
    expect(card?.querySelector("[data-preview]")?.getAttribute("data-preview")).toBe("off")
    // The ref input and preview toggle live in the popover opened by clicking the chip.
    await act(async () => {
      chip!.click()
      await new Promise((resolve) => { setTimeout(resolve, 20) })
    })
    expect(card?.querySelector<HTMLInputElement>("[data-reference-popover] input")?.getAttribute("aria-label")).toBe("Document reference id")
    expect(card?.querySelector<HTMLButtonElement>("[data-reference-popover] button")?.getAttribute("aria-label")).toBe("Show preview card")
  })

  it("opens toggles by default, persists only an explicit collapse to localStorage, and shows the child count while collapsed", async () => {
    window.localStorage.clear()
    const onChange = vi.fn()
    const blocks = hostBlocks([
      {
        id: "tg1", rev: 1, type: "toggle", title: "更多",
        children: [
          { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "子一" }] },
          { id: "p2", rev: 1, type: "paragraph", inline: [{ type: "text", text: "子二" }] },
        ],
      },
    ])
    await act(async () => {
      root.render(<BlockBodyEditor blocks={blocks} onChange={onChange} />)
    })
    const frame = container.querySelector<HTMLElement>(".bn-toggle-frame")
    const button = container.querySelector<HTMLButtonElement>(".bn-toggle-button")
    expect(frame?.getAttribute("data-toggle-open")).toBe("true")
    expect(button?.getAttribute("aria-expanded")).toBe("true")
    expect(button?.getAttribute("aria-label")).toBe("收起")
    expect(container.querySelector(".matter-toggle-count")?.textContent).toBe("")
    expect(window.localStorage.getItem("toggle-tg1")).toBeNull()
    // Collapse: view state goes to localStorage, the count appears in the title row.
    await act(async () => {
      button!.click()
      await new Promise((resolve) => { setTimeout(resolve, 30) })
    })
    expect(container.querySelector(".bn-toggle-frame")?.getAttribute("data-toggle-open")).toBe("false")
    expect(container.querySelector(".bn-toggle-button")?.getAttribute("aria-expanded")).toBe("false")
    expect(container.querySelector(".bn-toggle-button")?.getAttribute("aria-label")).toBe("展开")
    expect(container.querySelector(".matter-toggle-count")?.textContent).toBe("2 项")
    expect(window.localStorage.getItem("toggle-tg1")).toBe("false")
    // Expanding clears the count again.
    await act(async () => {
      container.querySelector<HTMLButtonElement>(".bn-toggle-button")!.click()
      await new Promise((resolve) => { setTimeout(resolve, 30) })
    })
    expect(container.querySelector(".bn-toggle-frame")?.getAttribute("data-toggle-open")).toBe("true")
    expect(container.querySelector(".matter-toggle-count")?.textContent).toBe("")
    expect(window.localStorage.getItem("toggle-tg1")).toBe("true")
    expect(onChange).not.toHaveBeenCalled()
  })

  it("shows the localized child count in English for a collapsed toggle", async () => {
    window.localStorage.clear()
    window.localStorage.setItem("toggle-tg1", "false")
    const blocks = hostBlocks([
      {
        id: "tg1", rev: 1, type: "toggle", title: "More",
        children: [{ id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "child" }] }],
      },
    ])
    await act(async () => {
      root.render(<BlockBodyEditor blocks={blocks} onChange={() => undefined} locale="en" />)
    })
    expect(container.querySelector(".matter-toggle-count")?.textContent).toBe("1 items")
    expect(container.querySelector(".bn-toggle-button")?.getAttribute("aria-label")).toBe("Expand")
  })

  it("creates a plain paragraph child when pressing Enter in an open toggle title instead of nesting another toggle", async () => {
    window.localStorage.clear()
    const blocks = hostBlocks([
      { id: "tg1", rev: 1, type: "toggle", title: "标题", children: [] },
    ])
    await act(async () => {
      root.render(<BlockBodyEditor blocks={blocks} onChange={() => undefined} />)
    })
    expect(container.querySelector(".bn-toggle-frame")?.getAttribute("data-toggle-open")).toBe("true")
    const editable = container.querySelector(".tiptap.ProseMirror") as HTMLElement
    const pm = probeEditorOf(container)
    selectProbeText(pm, "标题")
    editable.focus()
    await act(async () => {
      editable.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true, cancelable: true }))
      await new Promise((resolve) => { setTimeout(resolve, 40) })
    })
    const seen: { type: string; text: string }[] = []
    pm.view.state.doc.descendants((node) => { seen.push({ type: node.type.name, text: node.text ?? "" }) })
    // The toggle keeps its title and gains a plain paragraph child; no second toggle node is created.
    expect(seen.filter((entry) => entry.type === "toggleListItem")).toHaveLength(1)
    expect(seen.filter((entry) => entry.type === "paragraph")).toHaveLength(1)
  })

  it("blocks inline-mark shortcuts inside table cells and toggle titles while leaving prose editable", async () => {
    const blocks = hostBlocks([
      { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "普通段落" }] },
      {
        id: "tg1", rev: 1, type: "toggle", title: "折叠标题",
        children: [{ id: "c1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "子段落" }] }],
      },
      { id: "t1", rev: 1, type: "table", rows: [["列一", "列二"], ["甲", "乙"]] },
    ])
    await act(async () => {
      root.render(<BlockBodyEditor blocks={blocks} onChange={() => undefined} />)
    })
    const editable = container.querySelector(".tiptap.ProseMirror") as HTMLElement
    const pm = probeEditorOf(container)
    const marksOf = (text: string): string => marksOfProbeText(pm, text)
    const pressBold = async (text: string): Promise<KeyboardEvent> => {
      selectProbeText(pm, text)
      editable.focus()
      const event = new KeyboardEvent("keydown", { key: "b", code: "KeyB", keyCode: 66, ctrlKey: true, metaKey: true, bubbles: true, cancelable: true })
      await act(async () => {
        editable.dispatchEvent(event)
        await new Promise((resolve) => { setTimeout(resolve, 20) })
      })
      return event
    }
    // Table cell and toggle title: the shortcut is consumed, no bold mark lands.
    expect((await pressBold("列一")).defaultPrevented).toBe(true)
    expect(marksOf("列一")).toBe("[]")
    expect((await pressBold("折叠标题")).defaultPrevented).toBe(true)
    expect(marksOf("折叠标题")).toBe("[]")
    // Ordinary prose and toggle children are not intercepted: the guard lets
    // the keydown through (BlockNote's own mark shortcut handling decides marks).
    expect((await pressBold("普通段落")).defaultPrevented).toBe(false)
    expect((await pressBold("子段落")).defaultPrevented).toBe(false)
  })

  it("mounts the editable editor for table-bearing host blocks and saves the table", async () => {
    const onChange = vi.fn()
    const blocks = hostBlocks([
      { id: "t1", rev: 1, type: "table", rows: [["列一", "列二"], ["甲", "乙"]] },
      { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "说明" }] },
    ])
    await act(async () => {
      root.render(<BlockBodyEditor blocks={blocks} onChange={onChange} />)
    })
    expect(container.querySelector(".bn-editor")).toBeTruthy()
    expect(container.querySelector("table")).toBeTruthy()
    expect(container.textContent).toContain("列二")
    expect(onChange).not.toHaveBeenCalled()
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
    expect(onChange).toHaveBeenCalled()
    const emitted = onChange.mock.calls[0]?.[0] as readonly Block[]
    const table = emitted.find((block) => block.type === "table")
    expect(table).toMatchObject({ type: "table", rows: [["改列一", "列二"], ["甲", "乙"]] })
  })

  it("keeps unknown block types visible with their literal text", async () => {
    const blocks = hostBlocks([
      { id: "m1", rev: 1, type: "mermaid", code: "flowchart LR" },
    ])
    await act(async () => {
      root.render(<BlockBodyEditor blocks={blocks} onChange={() => undefined} />)
    })
    const note = container.querySelector('[data-readonly-unsupported="mermaid"]')
    expect(note).toBeTruthy()
    expect(note?.textContent).toContain("flowchart LR")
  })

  it("mounts the BlockNote editor inside a generic shell", async () => {
    const onChange = vi.fn()
    await act(async () => {
      root.render(
        <BlockBodyEditor
          blocks={sampleBlocks()}
          onChange={onChange}
          locale="zh"
          id="mail-body"
          className="mail-shell"
          ariaLabel="邮件正文"
        />,
      )
    })
    const shell = container.querySelector('[data-matter-body-editor="block"]') as HTMLElement | null
    expect(shell).toBeTruthy()
    expect(shell?.id).toBe("mail-body")
    expect(shell?.className).toContain("mail-shell")
    expect(shell?.getAttribute("role")).toBe("group")
    expect(shell?.getAttribute("aria-label")).toBe("邮件正文")
    expect(container.querySelector(".bn-editor")).toBeTruthy()
    expect(container.textContent).toContain("第一段")
    expect(container.textContent).toContain("标题")
    expect(onChange).not.toHaveBeenCalled()
  })

  it("installs shared editor styles with the generic selector and removes them on unmount", async () => {
    await act(async () => {
      root.render(<BlockBodyEditor blocks={[]} onChange={() => undefined} />)
    })
    const styles = Array.from(document.head.querySelectorAll("style[data-plugin]")).map((tag) => tag.textContent ?? "")
    expect(styles.length).toBeGreaterThan(0)
    const local = styles.find((text) => text.includes("data-matter-body-editor"))
    expect(local).toBeTruthy()
    expect(local).toContain("#matter-issue-body-editor")
    expect(local).toContain("[data-matter-body-editor]")
    await act(async () => { root.unmount() })
    expect(document.head.querySelectorAll("style[data-plugin]").length).toBe(0)
    root = createRoot(container)
  })

  it("shares editor style ownership across module copies and interleaved unmounts", async () => {
    document.head.innerHTML = ""
    clearStyleRegistry()
    vi.resetModules()
    const copyA = await import("../src/client/editor/editor-styles.ts")
    vi.resetModules()
    const copyB = await import("../src/client/editor/editor-styles.ts")
    expect(copyA.installEditorStyles).not.toBe(copyB.installEditorStyles)

    const disposeA = copyA.installEditorStyles()
    const disposeB = copyB.installEditorStyles()
    const tags = Array.from(document.head.querySelectorAll("style[data-plugin]"))
    expect(tags.length).toBeGreaterThan(0)

    // The copy that created the tags unmounts first; the other copy still uses them.
    disposeA()
    expect(Array.from(document.head.querySelectorAll("style[data-plugin]"))).toEqual(tags)
    disposeA()
    expect(Array.from(document.head.querySelectorAll("style[data-plugin]"))).toEqual(tags)

    // Only the last owner from the other module copy removes the shared tags.
    disposeB()
    expect(document.head.querySelectorAll("style[data-plugin]").length).toBe(0)
    disposeB()
    expect(document.head.querySelectorAll("style[data-plugin]").length).toBe(0)
  })

  it("treats an empty tree and a single empty paragraph as one blank document", async () => {
    const onChange = vi.fn()
    await act(async () => {
      root.render(<BlockBodyEditor blocks={[]} onChange={onChange} />)
    })
    const blockNode = container.querySelector(".bn-block-outer, .bn-block, .bn-block-content")
    expect(blockNode).toBeTruthy()
    await act(async () => {
      root.render(
        <BlockBodyEditor
          blocks={hostBlocks([{ id: "empty", rev: 1, type: "paragraph", inline: [] }])}
          onChange={onChange}
        />,
      )
      await new Promise((resolve) => { setTimeout(resolve, 20) })
    })
    expect(container.querySelector(".bn-block-outer, .bn-block, .bn-block-content")).toBe(blockNode)
    expect(onChange).not.toHaveBeenCalled()
    await act(async () => {
      root.render(<BlockBodyEditor blocks={[]} onChange={onChange} />)
      await new Promise((resolve) => { setTimeout(resolve, 20) })
    })
    expect(container.querySelector(".bn-block-outer, .bn-block, .bn-block-content")).toBe(blockNode)
    expect(onChange).not.toHaveBeenCalled()
  })

  it("keeps one editor instance when the locale prop changes", async () => {
    await act(async () => {
      root.render(<BlockBodyEditor blocks={sampleBlocks()} onChange={() => undefined} locale="zh" />)
    })
    const editorNode = container.querySelector(".bn-editor")
    expect(editorNode).toBeTruthy()
    await act(async () => {
      root.render(<BlockBodyEditor blocks={sampleBlocks()} onChange={() => undefined} locale="en" />)
    })
    expect(container.querySelector(".bn-editor")).toBe(editorNode)
    expect(container.textContent).toContain("第一段")
  })

  it("emits host blocks after a document edit", async () => {
    const onChange = vi.fn()
    await act(async () => {
      root.render(<BlockBodyEditor blocks={sampleBlocks()} onChange={onChange} />)
    })
    const editable = container.querySelector(".tiptap.ProseMirror") as HTMLElement | null
    expect(editable).toBeTruthy()
    await act(async () => {
      editable!.focus()
      editable!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true, cancelable: true }))
      await new Promise((resolve) => { setTimeout(resolve, 30) })
    })
    expect(onChange).toHaveBeenCalled()
    const emitted = onChange.mock.calls[0]?.[0] as readonly Block[]
    expect(emitted.length).toBeGreaterThan(sampleBlocks().length)
    expect(parseBlockArray(emitted).length).toBe(emitted.length)
    expect(emitted.some((block) => block.rev > 1)).toBe(true)
  })

  it("adopts external block updates without emitting a spurious change", async () => {
    const onChange = vi.fn()
    const first = sampleBlocks()
    await act(async () => {
      root.render(<BlockBodyEditor blocks={first} onChange={onChange} />)
    })
    const next = hostBlocks([
      { id: "p1", rev: 5, type: "paragraph", inline: [{ type: "text", text: "引用合并后的正文" }] },
    ])
    await act(async () => {
      root.render(<BlockBodyEditor blocks={next} onChange={onChange} />)
      await new Promise((resolve) => { setTimeout(resolve, 30) })
    })
    expect(container.textContent).toContain("引用合并后的正文")
    expect(container.textContent).not.toContain("第一段")
    expect(onChange).not.toHaveBeenCalled()
  })

  it("ignores host blocks that only differ in rev or default read-back fields", async () => {
    const onChange = vi.fn()
    await act(async () => {
      root.render(<BlockBodyEditor blocks={sampleBlocks()} onChange={onChange} />)
    })
    const sameContent = hostBlocks([
      {
        id: "p1", rev: 9, type: "paragraph",
        inline: [{ type: "text", text: "第一段", marks: [{ type: "bold" }] }],
      },
      { id: "h1", rev: 3, type: "heading", level: 2, inline: [{ type: "text", text: "标题" }] },
      { id: "t1", rev: 4, type: "todo", checked: false, inline: [{ type: "text", text: "待办" }] },
      { id: "u1", rev: 5, type: "bulletList", items: [[{ type: "text", text: "项目" }]] },
      { id: "d1", rev: 6, type: "divider" },
      { id: "c1", rev: 7, type: "code", code: "const a = 1", language: "ts" },
      { id: "i1", rev: 8, type: "image", url: "https://example.test/a.png", caption: "" },
      { id: "ir1", rev: 9, type: "issueRef", ref: "ISS-123" },
      { id: "dr1", rev: 10, type: "docRef", ref: "DOC-456", preview: false },
    ])
    await act(async () => {
      root.render(<BlockBodyEditor blocks={sameContent} onChange={onChange} />)
      await new Promise((resolve) => { setTimeout(resolve, 30) })
    })
    expect(container.textContent).toContain("第一段")
    expect(onChange).not.toHaveBeenCalled()
  })

  it("follows the host dark-theme marker", async () => {
    await act(async () => {
      root.render(<BlockBodyEditor blocks={[]} onChange={() => undefined} />)
    })
    expect(container.querySelector('[data-color-scheme="light"]')).toBeTruthy()
    await act(async () => {
      document.body.setAttribute("data-ds-dark-theme", "")
      await new Promise((resolve) => { setTimeout(resolve, 10) })
    })
    expect(container.querySelector('[data-color-scheme="dark"]')).toBeTruthy()
  })

  it("reports focus leaving the editor shell only", async () => {
    const onBlur = vi.fn()
    await act(async () => {
      root.render(<BlockBodyEditor blocks={sampleBlocks()} onChange={() => undefined} onBlur={onBlur} />)
    })
    const shell = container.querySelector('[data-matter-body-editor="block"]') as HTMLElement
    const inner = container.querySelector(".bn-editor") as HTMLElement
    await act(async () => {
      shell.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: inner }))
    })
    expect(onBlur).not.toHaveBeenCalled()
    await act(async () => {
      shell.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: document.body }))
    })
    expect(onBlur).toHaveBeenCalledTimes(1)
  })

  it("matches multi-block annotation text with the editor block separator", () => {
    const doc = {
      textBetween: (_from: number, _to: number, separator?: string) =>
        separator === "\n" ? "第一段\n第二段" : "第一段第二段",
    }
    expect(anchorText(doc, { from: 1, to: 10 })).toBe("第一段\n第二段")
  })

  it("creates a local annotation, puts it into the conversation input and deletes it", async () => {
    const annotationKey = "matter.ui-matter.annotations.ann-test"
    window.localStorage.removeItem(annotationKey)
    const enqueued: { readonly label: string; readonly context?: string; readonly quote: string; readonly comment: string }[] = []
    const opened: string[] = []
    const disposeBridge = setAnnotationSessionBridge({
      enqueue: async (input) => {
        enqueued.push(input)
        return { ok: true, sessionId: "session-1" }
      },
      open: (sessionId) => { opened.push(sessionId) },
    })
    const fakeEditor = {
      dictionary: {
        formatting_toolbar: { comment: { tooltip: "添加批注" } },
        annotation: {
          placeholder: "添加批注…",
          send: "发送批注",
          resolve: "解决",
          delete: "删除批注",
          close: "关闭",
          promptLabel: "批注",
          sessionSending: "正在填入会话输入框…",
          sessionSent: "已填入会话输入框",
          sessionFailed: "填入会话输入框失败",
          sessionUnavailable: "没有可用的会话窗口",
          openSession: "打开会话",
          retrySend: "重试",
        },
      },
    } as never
    function Harness(): ReactElement {
      const controls = useAnnotationControls()
      return (
        <button
          type="button"
          onClick={() => {
            controls?.openComposer({
              from: 1,
              to: 3,
              quote: "第一",
              rect: { left: 40, top: 40, right: 80, bottom: 60, width: 40, height: 20 },
            })
          }}
        >
          打开批注
        </button>
      )
    }
    await act(async () => {
      root.render(
        <AnnotationProvider editor={fakeEditor} storageKey={annotationKey} contextLabel="ISS-3 示例工单">
          <Harness />
        </AnnotationProvider>,
      )
    })
    await act(async () => { (container.querySelector("button") as HTMLButtonElement).click() })
    const composer = document.querySelector<HTMLElement>("[data-annotation-composer]")
    expect(composer).toBeTruthy()
    const input = composer?.querySelector<HTMLTextAreaElement>("textarea")
    expect(input).toBeTruthy()
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set
      setter?.call(input, "需要确认")
      input?.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await act(async () => {
      composer?.querySelector<HTMLButtonElement>('button[aria-label="发送批注"]')?.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    const thread = document.querySelector<HTMLElement>("[data-annotation-thread]")
    expect(thread?.textContent).toContain("需要确认")
    expect(enqueued).toHaveLength(1)
    expect(enqueued[0]).toEqual({
      label: "批注",
      context: "ISS-3 示例工单",
      quote: "第一",
      comment: "需要确认",
    })
    const delivery = thread?.querySelector<HTMLButtonElement>('[data-annotation-delivery="sent"]')
    expect(delivery?.textContent).toContain("已填入会话输入框")
    await act(async () => { delivery?.click() })
    expect(opened).toEqual(["session-1"])
    expect(JSON.parse(window.localStorage.getItem(annotationKey) ?? "[]")).toHaveLength(1)
    await act(async () => {
      thread?.querySelector<HTMLButtonElement>('button[aria-label="删除批注"]')?.click()
    })
    expect(document.querySelector("[data-annotation-thread]")).toBeNull()
    expect(JSON.parse(window.localStorage.getItem(annotationKey) ?? "[]")).toHaveLength(0)
    disposeBridge()
  })
  it("reports an unavailable conversation when no annotation bridge is installed", async () => {
    const annotationKey = "matter.ui-matter.annotations.ann-nobridge"
    window.localStorage.removeItem(annotationKey)
    const dispose = setAnnotationSessionBridge(null)
    const fakeEditor = {
      dictionary: {
        formatting_toolbar: { comment: { tooltip: "添加批注" } },
        annotation: {
          placeholder: "添加批注…",
          send: "发送批注",
          resolve: "解决",
          delete: "删除批注",
          close: "关闭",
          promptLabel: "批注",
          sessionSending: "正在填入会话输入框…",
          sessionSent: "已填入会话输入框",
          sessionFailed: "填入会话输入框失败",
          sessionUnavailable: "没有可用的会话窗口",
          openSession: "打开会话",
          retrySend: "重试",
        },
      },
    } as never
    function Harness(): ReactElement {
      const controls = useAnnotationControls()
      return (
        <button
          type="button"
          onClick={() => {
            controls?.openComposer({
              from: 1,
              to: 3,
              quote: "第一",
              rect: { left: 40, top: 40, right: 80, bottom: 60, width: 40, height: 20 },
            })
          }}
        >
          打开批注
        </button>
      )
    }
    await act(async () => {
      root.render(
        <AnnotationProvider editor={fakeEditor} storageKey={annotationKey}>
          <Harness />
        </AnnotationProvider>,
      )
    })
    await act(async () => { (container.querySelector("button") as HTMLButtonElement).click() })
    const composer = document.querySelector<HTMLElement>("[data-annotation-composer]")
    const input = composer?.querySelector<HTMLTextAreaElement>("textarea")
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set
      setter?.call(input, "离线批注")
      input?.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await act(async () => {
      composer?.querySelector<HTMLButtonElement>('button[aria-label="发送批注"]')?.click()
    })
    const thread = document.querySelector<HTMLElement>("[data-annotation-thread]")
    const failed = thread?.querySelector<HTMLElement>('[data-annotation-delivery="failed"]')
    expect(failed?.textContent).toContain("没有可用的会话窗口")
    dispose()
  })
})
