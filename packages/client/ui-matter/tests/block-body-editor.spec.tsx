// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { parseBlockArray, type Block } from "@matter/blocks"
import { BlockBodyEditor } from "../src/client/editor/BlockBodyEditor.tsx"
import { installDomShims } from "./dom-env.ts"

const STYLE_REGISTRY = Symbol.for("@matter/ui-matter/editor-styles")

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
})
