// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createTranslator } from "../src/client/locale.ts"
import type { MatterIssueSource } from "../src/client/contract/index.ts"
import { ProjectOverviewEditor } from "../src/client/detail/ProjectOverviewEditor.tsx"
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

async function buttonWith(text: string): Promise<HTMLButtonElement | undefined> {
  return Array.from(container.querySelectorAll("button")).find(button => button.textContent?.includes(text))
}

describe("ProjectOverviewEditor", () => {
  it("shows an unsupported-block overview read-only instead of crashing", async () => {
    const blocksJson = JSON.stringify([
      { id: "t1", rev: 1, type: "table", rows: [["列一", "列二"], ["甲", "乙"]] },
      { id: "c1", rev: 1, type: "callout", inline: [{ type: "text", text: "提示内容" }], tone: "info" },
      { id: "m1", rev: 1, type: "mermaid", code: "graph TD" },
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
    expect(container.querySelector('[data-tone="info"]')).toBeTruthy()
    expect(container.querySelector('[data-readonly-unsupported="mermaid"]')).toBeTruthy()
    expect(container.textContent).toContain("提示内容")
    expect(container.textContent).toContain("说明")
    expect(container.textContent).toContain(t("editorUnsupportedBlocks"))
  })

  it("mounts the editable editor for a callout-bearing overview", async () => {
    const blocksJson = JSON.stringify([
      { id: "c1", rev: 1, type: "callout", tone: "warn", inline: [{ type: "text", text: "提示内容" }] },
      { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "说明" }] },
    ])
    const source = {
      getDocumentForEditor: (_documentId: string) =>
        Promise.resolve({ id: "DOC-14", md: "", blocksJson, contentRev: 1 }),
    } as unknown as MatterIssueSource
    await act(async () => {
      root.render(<ProjectOverviewEditor source={source} documentId="DOC-14" t={t} editable />)
    })
    await flush()
    expect(container.querySelector('[data-overview-readonly="true"]')).toBeNull()
    expect(container.querySelector(".bn-editor")).toBeTruthy()
    expect(container.querySelector("[data-tone]")).toBeTruthy()
    expect(container.textContent).toContain("提示内容")
    expect(container.textContent).not.toContain(t("editorUnsupportedBlocks"))
  })

  it("mounts the editable editor for a toggle-bearing overview", async () => {
    const blocksJson = JSON.stringify([
      {
        id: "tg1", rev: 1, type: "toggle", title: "更多",
        children: [{ id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "子段落" }] }],
      },
    ])
    const source = {
      getDocumentForEditor: (_documentId: string) =>
        Promise.resolve({ id: "DOC-15", md: "", blocksJson, contentRev: 1 }),
    } as unknown as MatterIssueSource
    await act(async () => {
      root.render(<ProjectOverviewEditor source={source} documentId="DOC-15" t={t} editable />)
    })
    await flush()
    expect(container.querySelector('[data-overview-readonly="true"]')).toBeNull()
    expect(container.querySelector(".bn-editor")).toBeTruthy()
    expect(container.querySelector(".bn-toggle-frame")).toBeTruthy()
    expect(container.textContent).toContain("更多")
    expect(container.textContent).toContain("子段落")
    expect(container.textContent).not.toContain(t("editorUnsupportedBlocks"))
  })

  it("keeps a toggle with an unsupported child read-only in the overview", async () => {
    const blocksJson = JSON.stringify([
      {
        id: "tg1", rev: 1, type: "toggle", title: "更多",
        children: [{ id: "m1", rev: 1, type: "mermaid", code: "graph TD" }],
      },
    ])
    const source = {
      getDocumentForEditor: (_documentId: string) =>
        Promise.resolve({ id: "DOC-16", md: "", blocksJson, contentRev: 1 }),
    } as unknown as MatterIssueSource
    await act(async () => {
      root.render(<ProjectOverviewEditor source={source} documentId="DOC-16" t={t} editable />)
    })
    await flush()
    expect(container.querySelector('[data-overview-readonly="true"]')).toBeTruthy()
    expect(container.querySelector('[data-readonly-container="toggle"]')).toBeTruthy()
    expect(container.querySelector('[data-readonly-unsupported="mermaid"]')?.textContent).toContain("graph TD")
    expect(container.textContent).toContain(t("editorUnsupportedBlocks"))
  })

  it("mounts the editable editor for a table-bearing overview", async () => {
    const blocksJson = JSON.stringify([
      { id: "t1", rev: 1, type: "table", rows: [["列一", "列二"], ["甲", "乙"]] },
      { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "说明" }] },
    ])
    const source = {
      getDocumentForEditor: (_documentId: string) =>
        Promise.resolve({ id: "DOC-13", md: "", blocksJson, contentRev: 1 }),
    } as unknown as MatterIssueSource
    await act(async () => {
      root.render(<ProjectOverviewEditor source={source} documentId="DOC-13" t={t} editable />)
    })
    await flush()
    expect(container.querySelector('[data-overview-readonly="true"]')).toBeNull()
    expect(container.querySelector(".bn-editor")).toBeTruthy()
    expect(container.querySelector("table")).toBeTruthy()
    expect(container.textContent).toContain("列二")
    expect(container.textContent).not.toContain(t("editorUnsupportedBlocks"))
  })

  it("mounts the editable editor for a reference-bearing overview", async () => {
    const blocksJson = JSON.stringify([
      { id: "ir1", rev: 1, type: "issueRef", ref: "ISS-123" },
      { id: "dr1", rev: 1, type: "docRef", ref: "DOC-456", preview: false },
      { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "说明" }] },
    ])
    const source = {
      getDocumentForEditor: (_documentId: string) =>
        Promise.resolve({ id: "DOC-17", md: "", blocksJson, contentRev: 1 }),
    } as unknown as MatterIssueSource
    await act(async () => {
      root.render(<ProjectOverviewEditor source={source} documentId="DOC-17" t={t} editable />)
    })
    await flush()
    expect(container.querySelector('[data-overview-readonly="true"]')).toBeNull()
    expect(container.querySelector(".bn-editor")).toBeTruthy()
    expect(container.querySelector('[data-content-type="issueRef"]')).toBeTruthy()
    expect(container.querySelector('[data-content-type="docRef"]')).toBeTruthy()
    expect(container.querySelector<HTMLInputElement>('[data-content-type="issueRef"] input')?.value).toBe("ISS-123")
    expect(container.querySelector<HTMLInputElement>('[data-content-type="docRef"] input')?.value).toBe("DOC-456")
    expect(container.textContent).not.toContain(t("editorUnsupportedBlocks"))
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

  it("reads a versioned blocks envelope with no drift as editable", async () => {
    const blocksJson = JSON.stringify({
      blocksVersion: 1,
      blocks: [{ id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "版本包络" }] }],
    })
    const source = {
      getDocumentForEditor: (_documentId: string) =>
        Promise.resolve({ id: "DOC-18", md: "", blocksJson, contentRev: 1 }),
    } as unknown as MatterIssueSource
    await act(async () => {
      root.render(<ProjectOverviewEditor source={source} documentId="DOC-18" t={t} editable />)
    })
    await flush()
    expect(container.querySelector('[data-overview-readonly="true"]')).toBeNull()
    expect(container.querySelector(".bn-editor")).toBeTruthy()
    expect(container.textContent).toContain("版本包络")
  })

  it("keeps a drifted overview (unknown field plus unknown block type) read-only and visible", async () => {
    const blocksJson = JSON.stringify({
      blocksVersion: 1,
      blocks: [
        { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "保留段落" }], schemaVersion: 2 },
        { id: "u1", rev: 1, type: "futureWidget", payload: 1 },
      ],
    })
    const source = {
      getDocumentForEditor: (_documentId: string) =>
        Promise.resolve({ id: "DOC-19", md: "", blocksJson, contentRev: 1 }),
    } as unknown as MatterIssueSource
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    try {
      await act(async () => {
        root.render(<ProjectOverviewEditor source={source} documentId="DOC-19" t={t} editable />)
      })
      await flush()
      expect(container.querySelector('[data-overview-readonly="true"]')).toBeTruthy()
      expect(container.querySelector(".bn-editor")).toBeNull()
      expect(container.textContent).toContain("保留段落")
      expect(container.textContent).toContain(t("editorUnsupportedBlocks"))
      expect(container.querySelector('[role="alert"]')).toBeNull()
      expect(warning).toHaveBeenCalled()
    } finally {
      warning.mockRestore()
    }
  })

  it("reloads the latest content instead of retrying a stale contentRev on conflict", async () => {
    const firstBlocks = JSON.stringify([
      { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "旧版概览" }] },
    ])
    const latestBlocks = JSON.stringify([
      { id: "p2", rev: 2, type: "paragraph", inline: [{ type: "text", text: "服务端最新概览" }] },
    ])
    const reads: string[] = []
    const updates: { readonly baseContentRev: number; readonly blocksJson: string }[] = []
    let contentRev = 1
    let sequential = false
    let conflictOnce = true
    const source = {
      getDocumentForEditor: (documentId: string) => {
        reads.push(documentId)
        return Promise.resolve({
          id: documentId,
          md: "",
          blocksJson: sequential ? latestBlocks : firstBlocks,
          contentRev: sequential ? 2 : 1,
        })
      },
      updateDocumentContent: (request: { readonly documentId: string; readonly baseContentRev: number; readonly blocksJson: string }) => {
        updates.push({ baseContentRev: request.baseContentRev, blocksJson: request.blocksJson })
        if (conflictOnce) {
          conflictOnce = false
          sequential = true
          contentRev = 2
          return Promise.reject(Object.assign(new Error("document/conflict: stale contentRevision"), { code: "document/conflict" }))
        }
        if (request.baseContentRev !== contentRev) {
          return Promise.reject(Object.assign(new Error("document/conflict: stale contentRevision"), { code: "document/conflict" }))
        }
        contentRev += 1
        return Promise.resolve({ id: request.documentId, contentRev, rev: 1, kind: "doc", source: "matter", path: "", title: "", visibility: "workspace", workspaceId: "default", createdAt: 1, updatedAt: 1 })
      },
    } as unknown as MatterIssueSource
    await act(async () => {
      root.render(<ProjectOverviewEditor source={source} documentId="DOC-11" t={t} editable />)
    })
    await flush()
    expect(container.textContent).toContain("旧版概览")

    const editable = container.querySelector(".tiptap.ProseMirror") as HTMLElement | null
    expect(editable).toBeTruthy()
    await act(async () => {
      editable!.focus()
      editable!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true, cancelable: true }))
      await new Promise((resolve) => { setTimeout(resolve, 30) })
    })
    const shell = container.querySelector('[data-matter-body-editor="block"]') as HTMLElement | null
    expect(shell).toBeTruthy()
    await act(async () => {
      shell!.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: document.body }))
      await new Promise((resolve) => { setTimeout(resolve, 30) })
    })
    await flush()
    expect(updates).toHaveLength(1)
    expect(updates[0]!.baseContentRev).toBe(1)
    expect(container.textContent).toContain("旧版概览")
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(t("editorConflictReload"))

    // Editing again after a conflict must not re-fire the stale contentRev write.
    await act(async () => {
      editable!.focus()
      editable!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true, cancelable: true }))
      await new Promise((resolve) => { setTimeout(resolve, 900) })
    })
    expect(updates).toHaveLength(1)
    expect(container.querySelector('[role="alert"]')).toBeTruthy()

    const alert = container.querySelector('[role="alert"]')
    const actions = Array.from(alert?.querySelectorAll("button") ?? []).map(button => button.textContent?.trim() ?? "")
    expect(actions).not.toContain(t("retry"))
    expect(actions).toContain(t("editorReload"))

    await act(async () => {
      (await buttonWith(t("editorReload")))?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    await flush()
    expect(reads).toEqual(["DOC-11", "DOC-11"])
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(container.textContent).toContain("服务端最新概览")

    await act(async () => {
      const reloaded = container.querySelector(".tiptap.ProseMirror") as HTMLElement | null
      reloaded!.focus()
      reloaded!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true, cancelable: true }))
      await new Promise((resolve) => { setTimeout(resolve, 30) })
    })
    const reloadedShell = container.querySelector('[data-matter-body-editor="block"]') as HTMLElement | null
    await act(async () => {
      reloadedShell!.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: document.body }))
      await new Promise((resolve) => { setTimeout(resolve, 30) })
    })
    await flush()
    expect(updates).toHaveLength(2)
    expect(updates[1]!.baseContentRev).toBe(2)
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })

  it("shows a generic save failure with retry for non-conflict errors", async () => {
    const blocksJson = JSON.stringify([
      { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "概览" }] },
    ])
    const source = {
      getDocumentForEditor: (documentId: string) =>
        Promise.resolve({ id: documentId, md: "", blocksJson, contentRev: 1 }),
      updateDocumentContent: () => Promise.reject(new Error("network offline")),
    } as unknown as MatterIssueSource
    await act(async () => {
      root.render(<ProjectOverviewEditor source={source} documentId="DOC-12" t={t} editable />)
    })
    await flush()
    const editable = container.querySelector(".tiptap.ProseMirror") as HTMLElement | null
    await act(async () => {
      editable!.focus()
      editable!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true, cancelable: true }))
      await new Promise((resolve) => { setTimeout(resolve, 30) })
    })
    const shell = container.querySelector('[data-matter-body-editor="block"]') as HTMLElement | null
    await act(async () => {
      shell!.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: document.body }))
      await new Promise((resolve) => { setTimeout(resolve, 30) })
    })
    await flush()
    const alert = container.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain(t("editorSaveFailed"))
    expect(alert?.textContent).toContain("network offline")
    expect(alert?.textContent).not.toContain(t("editorConflictReload"))
    const actions = Array.from(alert?.querySelectorAll("button") ?? []).map(button => button.textContent?.trim() ?? "")
    expect(actions).toContain(t("retry"))
    expect(actions).toContain(t("editorReload"))
  })
})
