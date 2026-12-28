// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { IssueDetailDto, MatterIssueChange, MatterIssueSource } from "../src/client/contract/index.ts"
import { IssueBodyEditor } from "../src/client/editor/IssueBodyEditor.tsx"
import { createTranslator } from "../src/client/locale.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import { installDomShims } from "./dom-env.ts"

const t = createTranslator()
let container: HTMLDivElement
let root: Root

/** Minimal issue detail used by the save acknowledgement. */
function issue(contentRev: number): IssueDetailDto["issue"] {
  return {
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
    contentRev,
    createdAt: 1,
    updatedAt: 1,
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

/** Flush microtasks inside act. */
async function flush(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 6; index += 1) await Promise.resolve()
  })
}

/** Wait for timers inside act. */
async function wait(ms: number): Promise<void> {
  await act(async () => { await new Promise((resolve) => { setTimeout(resolve, ms) }) })
}

/** Press Enter in the live editor so BlockNote emits a change. */
async function enterInEditor(): Promise<void> {
  const editable = container.querySelector(".tiptap.ProseMirror") as HTMLElement | null
  expect(editable).toBeTruthy()
  await act(async () => {
    editable!.focus()
    editable!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true, cancelable: true }))
    await new Promise((resolve) => { setTimeout(resolve, 30) })
  })
}

/** Blur the inline section so a queued save flushes immediately. */
async function blurEditor(): Promise<void> {
  const section = container.querySelector('[data-matter-body-editor="inline"]') as HTMLElement | null
  expect(section).toBeTruthy()
  await act(async () => {
    section!.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: document.body }))
    await new Promise((resolve) => { setTimeout(resolve, 30) })
  })
}

/** Build a blocksJson payload with one paragraph. */
function paragraphJson(id: string, text: string, rev = 1): string {
  return JSON.stringify([{ id, rev, type: "paragraph", inline: [{ type: "text", text }] }])
}

/** A controllable issue source whose reads follow the server's current revision/content. */
function makeSource(initial: { readonly rev: number; readonly blocksJson: string }) {
  const server = { ...initial }
  const reads: string[] = []
  const updates: { readonly baseContentRev: number; readonly blocksJson: string }[] = []
  let listener: ((change: MatterIssueChange) => void) | undefined
  const base = createSampleIssueSource()
  let conflictOnce = false
  const source: MatterIssueSource = {
    ...base,
    getForEditor: (issueId: string) => {
      reads.push(issueId)
      return Promise.resolve({ id: issueId, md: "", blocksJson: server.blocksJson, contentRev: server.rev })
    },
    updateContent: (request) => {
      updates.push({ baseContentRev: request.baseContentRev ?? -1, blocksJson: request.blocksJson ?? "" })
      if (conflictOnce) {
        conflictOnce = false
        server.rev += 1
        server.blocksJson = paragraphJson("p2", "服务端最新正文", 2)
        return Promise.reject(Object.assign(new Error("issue/conflict: stale contentRevision"), { code: "issue/conflict" }))
      }
      if (request.baseContentRev !== server.rev) {
        return Promise.reject(Object.assign(new Error("issue/conflict: stale contentRevision"), { code: "issue/conflict" }))
      }
      server.rev += 1
      server.blocksJson = request.blocksJson ?? server.blocksJson
      return Promise.resolve({ ...issue(server.rev), md: "" })
    },
    subscribeChanges: (next) => {
      listener = next
      return () => { listener = undefined }
    },
  }
  return {
    source,
    reads,
    updates,
    emit: (change: MatterIssueChange): void => { listener?.(change) },
    armConflict: (): void => { conflictOnce = true },
    setServer: (next: { readonly rev: number; readonly blocksJson: string }): void => { server.rev = next.rev; server.blocksJson = next.blocksJson },
  }
}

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

describe("IssueBodyEditor conflict experience", () => {
  it("pauses autosave, locks the editor, explains the discarded edits, and recovers via reload only", async () => {
    const control = makeSource({ rev: 1, blocksJson: paragraphJson("p1", "旧正文") })
    control.armConflict()
    await act(async () => {
      root.render(<IssueBodyEditor source={control.source} issueId="ISS-1" md="" t={t} onSaved={() => undefined} />)
    })
    await wait(30)
    await enterInEditor()
    await blurEditor()
    await flush()
    expect(control.updates).toHaveLength(1)
    expect(control.updates[0]!.baseContentRev).toBe(1)

    const alert = container.querySelector('[role="alert"]')
    expect(alert?.getAttribute("data-editor-save-error")).toBe("conflict")
    expect(alert?.textContent).toContain(t("editorConflictReload"))
    expect(alert?.textContent).toContain(t("editorConflictDiscard"))
    const actions = Array.from(alert?.querySelectorAll("button") ?? []).map(button => button.textContent?.trim() ?? "")
    expect(actions).not.toContain(t("retry"))
    expect(actions).toEqual([t("editorReload")])

    // Blocked state is visible: paused status and a locked, read-only editor.
    expect(container.querySelector("[data-editor-paused]")?.textContent).toContain(t("editorConflictPaused"))
    const shell = container.querySelector('[data-matter-body-editor="issue"]')
    expect(shell?.getAttribute("data-editor-locked")).toBe("true")
    expect(shell?.getAttribute("aria-disabled")).toBe("true")
    const editable = container.querySelector(".tiptap.ProseMirror")
    expect(editable?.getAttribute("contenteditable")).toBe("false")

    // Editing again while blocked must not schedule a stale-rev write.
    await enterInEditor()
    await wait(900)
    expect(control.updates).toHaveLength(1)
    expect(container.querySelector('[role="alert"]')).toBeTruthy()

    // Reload fetches the latest revision and lifts the lock.
    const reload = Array.from(container.querySelectorAll("button")).find(button => button.textContent?.trim() === t("editorReload"))
    await act(async () => { reload?.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await flush()
    await wait(30)
    expect(control.reads).toEqual(["ISS-1", "ISS-1"])
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(container.querySelector("[data-editor-paused]")).toBeNull()
    expect(container.querySelector('[data-matter-body-editor="issue"]')?.getAttribute("aria-disabled")).toBeNull()
    expect(container.textContent).toContain("服务端最新正文")
    expect(container.querySelector(".tiptap.ProseMirror")?.getAttribute("contenteditable")).not.toBe("false")

    // Edits after reload save against the new revision.
    await enterInEditor()
    await blurEditor()
    await flush()
    expect(control.updates).toHaveLength(2)
    expect(control.updates[1]!.baseContentRev).toBe(2)
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })
})

describe("IssueBodyEditor live changes", () => {
  it("silently reloads the latest content when a matching change arrives while clean", async () => {
    const control = makeSource({ rev: 1, blocksJson: paragraphJson("p1", "本地旧正文") })
    await act(async () => {
      root.render(<IssueBodyEditor source={control.source} issueId="ISS-1" md="" t={t} onSaved={() => undefined} />)
    })
    await wait(30)
    expect(container.textContent).toContain("本地旧正文")
    expect(control.reads).toEqual(["ISS-1"])

    control.setServer({ rev: 2, blocksJson: paragraphJson("p2", "别处更新后的正文", 2) })
    await act(async () => { control.emit({ kind: "issue", id: "ISS-1" }) })
    await flush()
    await wait(30)
    expect(control.reads).toEqual(["ISS-1", "ISS-1"])
    expect(container.textContent).toContain("别处更新后的正文")
    expect(container.textContent).not.toContain("本地旧正文")
    expect(container.querySelector("[data-editor-remote-update]")).toBeNull()
    expect(container.querySelector(".bn-editor")).toBeTruthy()
  })

  it("ignores changes for another target or namespace", async () => {
    const control = makeSource({ rev: 1, blocksJson: paragraphJson("p1", "本地旧正文") })
    await act(async () => {
      root.render(<IssueBodyEditor source={control.source} issueId="ISS-1" md="" t={t} onSaved={() => undefined} />)
    })
    await wait(30)
    await act(async () => {
      control.emit({ kind: "issue", id: "ISS-2" })
      control.emit({ kind: "document", id: "ISS-1" })
      control.emit({ kind: "project", id: "ISS-1" })
    })
    await flush()
    expect(control.reads).toEqual(["ISS-1"])
    expect(container.querySelector("[data-editor-remote-update]")).toBeNull()
  })

  it("shows a reload notice instead of overwriting unsaved local edits", async () => {
    const control = makeSource({ rev: 1, blocksJson: paragraphJson("p1", "本地旧正文") })
    await act(async () => {
      root.render(<IssueBodyEditor source={control.source} issueId="ISS-1" md="" t={t} onSaved={() => undefined} />)
    })
    await wait(30)
    await enterInEditor()
    control.setServer({ rev: 2, blocksJson: paragraphJson("p2", "别处更新后的正文", 2) })
    await act(async () => { control.emit({ kind: "issue", id: "ISS-1" }) })
    await flush()
    await wait(30)
    // Local editor content is kept (not replaced) and the notice offers reload.
    expect(container.querySelector("[data-editor-remote-update]")).toBeTruthy()
    expect(container.querySelector("[data-editor-remote-update]")?.textContent).toContain(t("editorRemoteUpdate"))
    expect(container.querySelector(".bn-editor")).toBeTruthy()
    expect(container.textContent).not.toContain("别处更新后的正文")

    const reload = Array.from(container.querySelectorAll("[data-editor-remote-update] button"))
      .find(button => button.textContent?.trim() === t("editorReload"))
    await act(async () => { reload?.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await flush()
    await wait(30)
    expect(container.querySelector("[data-editor-remote-update]")).toBeNull()
    expect(container.textContent).toContain("别处更新后的正文")
  })

  it("ignores the editor's own save echo so a successful save does not reload", async () => {
    const control = makeSource({ rev: 1, blocksJson: paragraphJson("p1", "原始正文") })
    await act(async () => {
      root.render(<IssueBodyEditor source={control.source} issueId="ISS-1" md="" t={t} onSaved={() => undefined} />)
    })
    await wait(30)
    await enterInEditor()
    await blurEditor()
    await flush()
    expect(control.updates).toHaveLength(1)
    expect(control.reads).toEqual(["ISS-1"])
    const editorNode = container.querySelector(".bn-editor")

    // The source emits the save's own invalidation; the server rev matches the
    // revision the save returned, so the editor must not replace its content.
    await act(async () => { control.emit({ kind: "issue", id: "ISS-1" }) })
    await flush()
    await wait(30)
    expect(control.reads).toEqual(["ISS-1", "ISS-1"])
    expect(container.querySelector(".bn-editor")).toBe(editorNode)
    expect(container.querySelector("[data-editor-remote-update]")).toBeNull()
  })

  it("works without a subscribeChanges port", async () => {
    const control = makeSource({ rev: 1, blocksJson: paragraphJson("p1", "无订阅正文") })
    const { subscribeChanges: _omitted, ...source } = control.source
    void _omitted
    await act(async () => {
      root.render(<IssueBodyEditor source={source} issueId="ISS-1" md="" t={t} onSaved={() => undefined} />)
    })
    await wait(30)
    expect(container.textContent).toContain("无订阅正文")
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })
})
