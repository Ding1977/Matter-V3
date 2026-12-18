// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createTranslator } from "../src/client/locale.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import { IssueDetailView } from "../src/client/views/IssueDetailView.tsx"
import { WIDTH_STEP, WidthHandle } from "../src/client/views/WidthHandle.tsx"
import { installDomShims } from "./dom-env.ts"

const t = createTranslator()
const STORAGE_KEY = "matter.detail.width"

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  installDomShims()
  stubPointerCapture()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  localStorage.clear()
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  localStorage.clear()
})

/** Let the source promise settle inside act. */
async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

/** One rAF turn, so a throttled drag report lands. */
async function nextFrame(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => { requestAnimationFrame(() => { resolve() }) })
  })
}

/** Pointer capture is not in jsdom; the handle only needs the bookkeeping to exist. */
function stubPointerCapture(): void {
  const captured = new WeakMap<Element, Set<number>>()
  Object.defineProperty(Element.prototype, "setPointerCapture", {
    configurable: true,
    value(this: Element, id: number) {
      captured.set(this, new Set(captured.get(this) ?? []).add(id))
    },
  })
  Object.defineProperty(Element.prototype, "releasePointerCapture", {
    configurable: true,
    value(this: Element, id: number) { captured.get(this)?.delete(id) },
  })
  Object.defineProperty(Element.prototype, "hasPointerCapture", {
    configurable: true,
    value(this: Element, id: number) { return captured.get(this)?.has(id) ?? false },
  })
}

/** A pointer event jsdom can build: PointerEvent where it has one, a MouseEvent carrying the id otherwise. */
function pointer(type: string, init: { pointerId: number; clientX: number; button?: number }): Event {
  const { pointerId, ...mouse } = init
  if (typeof PointerEvent === "function") {
    return new PointerEvent(type, { ...mouse, pointerId, bubbles: true, cancelable: true })
  }
  const event = new MouseEvent(type, { ...mouse, bubbles: true, cancelable: true })
  Object.defineProperty(event, "pointerId", { value: pointerId })
  return event
}

async function fire(element: Element, event: Event): Promise<void> {
  await act(async () => {
    element.dispatchEvent(event)
  })
}

async function key(element: Element, k: string): Promise<void> {
  await fire(element, new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }))
}

/** Render one handle and return it with its change spy. */
async function renderHandle(side: "left" | "right", value = 500): Promise<{ handle: HTMLElement; onChange: ReturnType<typeof vi.fn> }> {
  const onChange = vi.fn()
  await act(async () => {
    root.render(<WidthHandle side={side} min={320} max={600} value={value} label={`${side} edge`} onChange={onChange} />)
  })
  const handle = container.querySelector<HTMLElement>('[role="separator"]')
  expect(handle).toBeTruthy()
  return { handle: handle as HTMLElement, onChange }
}

/** Drag one handle from `from` to `to` and release. */
async function drag(handle: HTMLElement, from: number, to: number): Promise<void> {
  await fire(handle, pointer("pointerdown", { pointerId: 7, clientX: from, button: 0 }))
  await fire(handle, pointer("pointermove", { pointerId: 7, clientX: to }))
  await nextFrame()
  await fire(handle, pointer("pointerup", { pointerId: 7, clientX: to }))
}

/** The detail body's column and handles, once the sample record has loaded. */
async function renderDetail(): Promise<{ column: HTMLElement; left: HTMLElement; right: HTMLElement }> {
  stubPointerCapture()
  await act(async () => {
    root.render(<IssueDetailView source={createSampleIssueSource()} t={t} issueId="ISS-21" />)
  })
  await flush()
  const column = container.querySelector<HTMLElement>("[data-matter-detail-column]")
  const handles = container.querySelectorAll<HTMLElement>('[role="separator"]')
  expect(column).toBeTruthy()
  expect(handles).toHaveLength(2)
  const [left, right] = handles
  return { column: column as HTMLElement, left: left as HTMLElement, right: right as HTMLElement }
}

describe("WidthHandle", () => {
  it("is a named vertical separator with its value range", async () => {
    const { handle } = await renderHandle("right")
    expect(handle.getAttribute("aria-orientation")).toBe("vertical")
    expect(handle.getAttribute("aria-label")).toBe("right edge")
    expect(handle.getAttribute("aria-valuemin")).toBe("320")
    expect(handle.getAttribute("aria-valuemax")).toBe("600")
    expect(handle.getAttribute("aria-valuenow")).toBe("500")
    expect(handle.tabIndex).toBe(0)
  })

  it("widens by twice the travel when the right edge is dragged out, and narrows when dragged in", async () => {
    const { handle, onChange } = await renderHandle("right")
    await drag(handle, 100, 150)
    expect(onChange).toHaveBeenLastCalledWith(600)
    await drag(handle, 100, 60)
    expect(onChange).toHaveBeenLastCalledWith(420)
  })

  it("widens by twice the travel when the left edge is dragged out, and narrows when dragged in", async () => {
    const { handle, onChange } = await renderHandle("left")
    await drag(handle, 100, 50)
    expect(onChange).toHaveBeenLastCalledWith(600)
    await drag(handle, 100, 140)
    expect(onChange).toHaveBeenLastCalledWith(420)
  })

  it("reports nothing for a press that never moves, and clamps to its range", async () => {
    stubPointerCapture()
    const { handle, onChange } = await renderHandle("right")
    await fire(handle, pointer("pointerdown", { pointerId: 7, clientX: 100, button: 0 }))
    expect(handle.hasPointerCapture(7)).toBe(true)
    expect(handle.getAttribute("data-dragging")).toBe("true")
    await fire(handle, pointer("pointermove", { pointerId: 7, clientX: 100 }))
    await nextFrame()
    expect(onChange).not.toHaveBeenCalled()
    await fire(handle, pointer("pointermove", { pointerId: 7, clientX: 900 }))
    await fire(handle, pointer("pointerup", { pointerId: 7, clientX: 900 }))
    expect(onChange).toHaveBeenLastCalledWith(600)
    expect(handle.hasPointerCapture(7)).toBe(false)
    expect(handle.hasAttribute("data-dragging")).toBe(false)
  })

  it("ignores a secondary button and another pointer's events, and ends on cancel", async () => {
    stubPointerCapture()
    const { handle, onChange } = await renderHandle("right")
    await fire(handle, pointer("pointerdown", { pointerId: 1, clientX: 100, button: 2 }))
    expect(handle.hasAttribute("data-dragging")).toBe(false)
    await fire(handle, pointer("pointerdown", { pointerId: 1, clientX: 100, button: 0 }))
    await fire(handle, pointer("pointermove", { pointerId: 2, clientX: 300 }))
    await nextFrame()
    expect(onChange).not.toHaveBeenCalled()
    await fire(handle, pointer("pointercancel", { pointerId: 1, clientX: 100 }))
    expect(handle.hasAttribute("data-dragging")).toBe(false)
  })

  it("moves its own edge with the arrow keys and jumps with Home and End", async () => {
    const right = await renderHandle("right")
    await key(right.handle, "ArrowRight")
    await key(right.handle, "ArrowLeft")
    await key(right.handle, "End")
    await key(right.handle, "Home")
    await key(right.handle, "a")
    expect(right.onChange.mock.calls.map(([width]) => width)).toEqual([500 + WIDTH_STEP, 500 - WIDTH_STEP, 600, 320])

    const left = await renderHandle("left")
    // The left edge moves the other way: ArrowLeft widens, ArrowRight narrows.
    await key(left.handle, "ArrowLeft")
    await key(left.handle, "ArrowRight")
    expect(left.onChange.mock.calls.map(([width]) => width)).toEqual([500 + WIDTH_STEP, 500 - WIDTH_STEP])
  })
})

describe("IssueDetailView column width", () => {
  it("draws a centred column from the stored preference, bounded by two handles", async () => {
    localStorage.setItem(STORAGE_KEY, "500")
    const { column, left, right } = await renderDetail()
    expect(column.style.width).toBe("500px")
    expect(left.getAttribute("aria-valuenow")).toBe("500")
    expect(right.getAttribute("aria-valuenow")).toBe("500")
    expect(left.getAttribute("aria-label")).toContain("左侧")
    expect(right.getAttribute("aria-label")).toContain("右侧")
  })

  it("widens symmetrically from either edge and stores the result", async () => {
    localStorage.setItem(STORAGE_KEY, "500")
    const { column, left, right } = await renderDetail()
    await drag(right, 400, 430)
    expect(column.style.width).toBe("560px")
    expect(localStorage.getItem(STORAGE_KEY)).toBe("560")
    await drag(left, 100, 80)
    expect(column.style.width).toBe("600px")
    expect(localStorage.getItem(STORAGE_KEY)).toBe("600")
  })

  it("keeps the stored width in step with the keyboard", async () => {
    localStorage.setItem(STORAGE_KEY, "500")
    const { column, right } = await renderDetail()
    await key(right, "ArrowRight")
    expect(column.style.width).toBe(`${500 + WIDTH_STEP}px`)
    expect(localStorage.getItem(STORAGE_KEY)).toBe(String(500 + WIDTH_STEP))
  })

  it("clamps a stored preference that is outside the content range", async () => {
    localStorage.setItem(STORAGE_KEY, "5000")
    const { column, right } = await renderDetail()
    expect(column.style.width).toBe("960px")
    expect(right.getAttribute("aria-valuenow")).toBe("960")
  })
})
