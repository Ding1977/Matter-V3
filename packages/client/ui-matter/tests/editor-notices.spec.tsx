// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { EditorErrorAlert, EditorRemoteUpdateNotice } from "../src/client/editor/EditorNotices.tsx"
import { saveErrorOf } from "../src/client/editor/save-error.ts"
import { createTranslator } from "../src/client/locale.ts"

const t = createTranslator()
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
})

/** Render one element and flush. */
function render(element: React.ReactElement): void {
  act(() => { root.render(element) })
}

describe("EditorErrorAlert", () => {
  it("renders a conflict as an alert with message, discard detail and reload only", () => {
    const onRetry = vi.fn()
    const onReload = vi.fn()
    const error = saveErrorOf(Object.assign(new Error("issue/conflict"), { code: "issue/conflict" }), t)
    render(<EditorErrorAlert error={error} t={t} onRetry={onRetry} onReload={onReload} />)
    const alert = container.querySelector('[role="alert"]')
    expect(alert?.getAttribute("data-editor-save-error")).toBe("conflict")
    expect(alert?.textContent).toContain(t("editorConflictReload"))
    expect(alert?.textContent).toContain(t("editorConflictDiscard"))
    const buttons = Array.from(alert?.querySelectorAll("button") ?? [])
    expect(buttons.map(button => button.textContent?.trim())).toEqual([t("editorReload")])
    act(() => { buttons[0]?.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    expect(onReload).toHaveBeenCalledTimes(1)
    expect(onRetry).not.toHaveBeenCalled()
  })

  it("renders a generic failure with retry and reload and no discard detail", () => {
    const onRetry = vi.fn()
    const onReload = vi.fn()
    const error = saveErrorOf(new Error("network offline"), t)
    render(<EditorErrorAlert error={error} t={t} onRetry={onRetry} onReload={onReload} />)
    const alert = container.querySelector('[role="alert"]')
    expect(alert?.getAttribute("data-editor-save-error")).toBe("error")
    expect(alert?.textContent).toContain(t("editorSaveFailed"))
    expect(alert?.textContent).not.toContain(t("editorConflictDiscard"))
    expect(alert?.querySelector("[data-editor-error-detail]")).toBeNull()
    const buttons = Array.from(alert?.querySelectorAll("button") ?? [])
    expect(buttons.map(button => button.textContent?.trim())).toEqual([t("retry"), t("editorReload")])
    act(() => { buttons[0]?.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    expect(onRetry).toHaveBeenCalledTimes(1)
  })
})

describe("EditorRemoteUpdateNotice", () => {
  it("renders a status notice with the remote-update text and a reload action", () => {
    const onReload = vi.fn()
    render(<EditorRemoteUpdateNotice t={t} onReload={onReload} />)
    const notice = container.querySelector('[role="status"]')
    expect(notice?.getAttribute("data-editor-remote-update")).toBe("")
    expect(notice?.textContent).toContain(t("editorRemoteUpdate"))
    const button = notice?.querySelector("button")
    expect(button?.textContent?.trim()).toBe(t("editorReload"))
    act(() => { button?.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    expect(onReload).toHaveBeenCalledTimes(1)
  })
})
