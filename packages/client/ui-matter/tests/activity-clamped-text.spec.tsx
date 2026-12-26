// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ActivityClampedText } from "../src/client/detail/activity/ActivityClampedText.tsx"
import { textCollapses, shownRowCount } from "../src/client/detail/activity/activity-clamp.ts"
import { createTranslator } from "../src/client/locale.ts"
import { installDomShims, triggerResizeObservers } from "./dom-env.ts"

const t = createTranslator()
const TEXT = "line 1\nline 2\nline 3\nline 4\nline 5\nline 6\nline 7"

let container: HTMLDivElement
let root: Root
let computedLineHeight: () => string

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  installDomShims()
  computedLineHeight = () => "19px"
  vi.spyOn(window, "getComputedStyle").mockImplementation(() => ({ lineHeight: computedLineHeight() }) as CSSStyleDeclaration)
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  document.body.innerHTML = ""
  vi.restoreAllMocks()
})

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

async function render(text = TEXT, variant: "default" | "underlined" = "default", onToggle?: () => void): Promise<HTMLElement> {
  await act(async () => {
    root.render(<ActivityClampedText text={text} t={t} variant={variant} {...(onToggle === undefined ? {} : { onToggle })} />)
  })
  await flush()
  const body = container.querySelector<HTMLElement>("div[id]")
  expect(body).toBeTruthy()
  return body as HTMLElement
}

function setBodyHeight(body: HTMLElement, lines: number): void {
  Object.defineProperty(body, "scrollHeight", { configurable: true, get: () => lines * 19 })
}

async function trigger(body: HTMLElement): Promise<void> {
  await act(async () => { triggerResizeObservers(body) })
  await flush()
}

async function click(element: Element | null | undefined): Promise<void> {
  expect(element).toBeTruthy()
  await act(async () => { element?.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
  await flush()
}

function toggleButton(): HTMLButtonElement | null {
  return container.querySelector<HTMLButtonElement>("[data-activity-clamp-toggle]")
}

describe("activity clamp pure functions", () => {
  it("keeps hidden tails shorter than three lines and collapses at six lines", () => {
    expect(shownRowCount(4, 3, 3)).toBe(4)
    expect(shownRowCount(5, 3, 3)).toBe(5)
    expect(shownRowCount(6, 3, 3)).toBe(3)
    expect(textCollapses(3 * 19, 3 * 19, 19)).toBe(false)
    expect(textCollapses(4 * 19, 3 * 19, 19)).toBe(false)
    expect(textCollapses(5 * 19, 3 * 19, 19)).toBe(false)
    expect(textCollapses(6 * 19, 3 * 19, 19)).toBe(true)
    expect(textCollapses(7 * 19, 3 * 19, 19)).toBe(true)
    expect(textCollapses(6 * 19, 3 * 19, 0)).toBe(false)
    expect(textCollapses(3 * 19, 3 * 19 + 0.0000001, 19)).toBe(false)
  })
})

describe("ActivityClampedText", () => {
  it("shows no toggle at three, four or five lines and appears at six lines", async () => {
    const body = await render()
    setBodyHeight(body, 3)
    await trigger(body)
    expect(toggleButton()).toBeNull()
    expect(body.hasAttribute("data-activity-clamped")).toBe(false)

    setBodyHeight(body, 4)
    await trigger(body)
    expect(toggleButton()).toBeNull()

    setBodyHeight(body, 5)
    await trigger(body)
    expect(toggleButton()).toBeNull()

    const firstChild = body.firstElementChild as HTMLElement
    expect(firstChild).toBeTruthy()
    setBodyHeight(body, 6)
    await act(async () => { triggerResizeObservers(firstChild) })
    await flush()
    expect(toggleButton()?.textContent).toContain(t("activityShowMore"))
    expect(body.hasAttribute("data-activity-clamped")).toBe(true)
    expect(body.hasAttribute("class")).toBe(true)
  })

  it("recomputes on ResizeObserver changes (5→7 appears, 7→5 disappears)", async () => {
    const body = await render()
    setBodyHeight(body, 5)
    await trigger(body)
    expect(toggleButton()).toBeNull()

    setBodyHeight(body, 7)
    await trigger(body)
    expect(toggleButton()).toBeTruthy()

    setBodyHeight(body, 5)
    await trigger(body)
    expect(toggleButton()).toBeNull()
    expect(body.hasAttribute("data-activity-clamped")).toBe(false)

    setBodyHeight(body, 7)
    await trigger(body)
    expect(toggleButton()).toBeTruthy()
  })

  it("toggles aria-expanded, label and clamped class and links aria-controls to the body id", async () => {
    const body = await render()
    setBodyHeight(body, 6)
    await trigger(body)
    const button = toggleButton()
    expect(button).toBeTruthy()
    expect(button?.type).toBe("button")
    expect(button?.getAttribute("aria-expanded")).toBe("false")
    expect(button?.textContent).toBe(t("activityShowMore"))
    expect(button?.dataset["variant"]).toBe("default")
    expect(button?.querySelector("svg")).toBeNull()
    const controlled = button?.getAttribute("aria-controls") ?? ""
    expect(controlled).toBe(body.id)
    expect(document.getElementById(controlled)).toBe(body)

    await click(button)
    expect(toggleButton()?.getAttribute("aria-expanded")).toBe("true")
    expect(toggleButton()?.textContent).toBe(t("activityShowLess"))
    expect(body.hasAttribute("data-activity-clamped")).toBe(false)
    expect(body.hasAttribute("class")).toBe(false)

    await click(toggleButton())
    expect(toggleButton()?.getAttribute("aria-expanded")).toBe("false")
    expect(toggleButton()?.textContent).toBe(t("activityShowMore"))
    expect(body.hasAttribute("data-activity-clamped")).toBe(true)
    expect(body.hasAttribute("class")).toBe(true)
  })

  it("stops measuring once opened and keeps the toggle while open", async () => {
    const body = await render()
    setBodyHeight(body, 6)
    await trigger(body)
    await click(toggleButton())
    expect(toggleButton()?.getAttribute("aria-expanded")).toBe("true")
    const styleCallsBefore = vi.mocked(window.getComputedStyle).mock.calls.length
    setBodyHeight(body, 10)
    await trigger(body)
    expect(toggleButton()?.getAttribute("aria-expanded")).toBe("true")
    expect(toggleButton()?.textContent).toBe(t("activityShowLess"))
    expect(body.hasAttribute("data-activity-clamped")).toBe(false)
    expect(vi.mocked(window.getComputedStyle).mock.calls.length).toBe(styleCallsBefore)
  })

  it("uses the fallback line height when computed style is empty or normal", async () => {
    for (const raw of ["", "normal"]) {
      computedLineHeight = () => raw
      const body = await render()
      setBodyHeight(body, 5)
      await trigger(body)
      expect(toggleButton(), `5 lines with ${raw || "empty"}`).toBeNull()
      setBodyHeight(body, 6)
      await trigger(body)
      expect(toggleButton(), `6 lines with ${raw || "empty"}`).toBeTruthy()
      act(() => { root.unmount() })
      root = createRoot(container)
      container.innerHTML = ""
    }
  })

  it("renders the underlined variant with a chevron and calls onToggle before changing state", async () => {
    const onToggle = vi.fn()
    const body = await render(TEXT, "underlined", onToggle)
    setBodyHeight(body, 6)
    await trigger(body)
    const button = toggleButton()
    expect(button?.dataset["variant"]).toBe("underlined")
    const icon = button?.querySelector("svg")
    expect(icon).toBeTruthy()
    expect(icon?.getAttribute("aria-hidden")).toBe("true")
    expect(button?.dataset["open"]).toBeUndefined()
    await click(button)
    expect(onToggle).toHaveBeenCalledTimes(1)
    expect(toggleButton()?.dataset["open"]).toBe("true")
    expect(toggleButton()?.getAttribute("aria-expanded")).toBe("true")
  })

  it("auto-expands the underlined variant when focus-visible lands in hidden content", async () => {
    const onToggle = vi.fn()
    const body = await render("**hidden link**\n\nline 2\n\nline 3\n\nline 4\n\nline 5\n\nline 6", "underlined", onToggle)
    setBodyHeight(body, 6)
    await trigger(body)
    expect(toggleButton()?.getAttribute("aria-expanded")).toBe("false")
    const target = body.querySelector("strong")
    expect(target).toBeTruthy()
    vi.spyOn(Element.prototype, "matches").mockImplementation((selector: string) => selector === ":focus-visible")
    const bodyRect = { top: 0, bottom: 50, left: 0, right: 0, width: 0, height: 50, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
    const targetRect = { top: 100, bottom: 120, left: 0, right: 0, width: 0, height: 20, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
    vi.spyOn(body, "getBoundingClientRect").mockReturnValue(bodyRect)
    vi.spyOn(target as Element, "getBoundingClientRect").mockReturnValue(targetRect)
    await act(async () => { target?.dispatchEvent(new FocusEvent("focusin", { bubbles: true })) })
    await flush()
    expect(onToggle).toHaveBeenCalledTimes(1)
    expect(toggleButton()?.getAttribute("aria-expanded")).toBe("true")
    expect(body.hasAttribute("data-activity-clamped")).toBe(false)
  })

  it("auto-expands the underlined variant when the body has scrolled", async () => {
    const onToggle = vi.fn()
    const body = await render(TEXT, "underlined", onToggle)
    setBodyHeight(body, 6)
    await trigger(body)
    Object.defineProperty(body, "scrollTop", { configurable: true, writable: true, value: 12 })
    const target = body.querySelector("p")
    expect(target).toBeTruthy()
    vi.spyOn(Element.prototype, "matches").mockReturnValue(true)
    const rect = { top: 0, bottom: 50, left: 0, right: 0, width: 0, height: 50, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
    vi.spyOn(body, "getBoundingClientRect").mockReturnValue(rect)
    vi.spyOn(target as Element, "getBoundingClientRect").mockReturnValue({ ...rect, top: 0, bottom: 10 } as DOMRect)
    await act(async () => { target?.dispatchEvent(new FocusEvent("focusin", { bubbles: true })) })
    await flush()
    expect(onToggle).toHaveBeenCalledTimes(1)
    expect(toggleButton()?.getAttribute("aria-expanded")).toBe("true")
  })

  it("does not auto-expand when focus is not focus-visible or not inside hidden content", async () => {
    const onToggle = vi.fn()
    const body = await render(TEXT, "underlined", onToggle)
    setBodyHeight(body, 6)
    await trigger(body)
    const target = body.querySelector("p")
    expect(target).toBeTruthy()
    const rect = { top: 0, bottom: 50, left: 0, right: 0, width: 0, height: 50, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
    vi.spyOn(body, "getBoundingClientRect").mockReturnValue(rect)
    vi.spyOn(target as Element, "getBoundingClientRect").mockReturnValue({ ...rect, top: 0, bottom: 10 } as DOMRect)

    vi.spyOn(Element.prototype, "matches").mockReturnValue(false)
    await act(async () => { target?.dispatchEvent(new FocusEvent("focusin", { bubbles: true })) })
    await flush()
    expect(toggleButton()?.getAttribute("aria-expanded")).toBe("false")
    expect(onToggle).not.toHaveBeenCalled()

    vi.spyOn(Element.prototype, "matches").mockReturnValue(true)
    await act(async () => { target?.dispatchEvent(new FocusEvent("focusin", { bubbles: true })) })
    await flush()
    expect(toggleButton()?.getAttribute("aria-expanded")).toBe("false")
    expect(onToggle).not.toHaveBeenCalled()
  })

  it("never auto-expands the default variant on focus", async () => {
    const onToggle = vi.fn()
    const body = await render(TEXT, "default", onToggle)
    setBodyHeight(body, 6)
    await trigger(body)
    const target = body.querySelector("p")
    expect(target).toBeTruthy()
    vi.spyOn(Element.prototype, "matches").mockReturnValue(true)
    const rect = { top: 100, bottom: 120, left: 0, right: 0, width: 0, height: 20, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
    vi.spyOn(body, "getBoundingClientRect").mockReturnValue({ ...rect, top: 0, bottom: 50 } as DOMRect)
    vi.spyOn(target as Element, "getBoundingClientRect").mockReturnValue(rect)
    await act(async () => { target?.dispatchEvent(new FocusEvent("focusin", { bubbles: true })) })
    await flush()
    expect(toggleButton()?.getAttribute("aria-expanded")).toBe("false")
    expect(onToggle).not.toHaveBeenCalled()
  })

  it("treats empty text and short text as non-collapsible", async () => {
    const emptyBody = await render("")
    expect(toggleButton()).toBeNull()
    setBodyHeight(emptyBody, 0)
    await trigger(emptyBody)
    expect(toggleButton()).toBeNull()
    const body = await render("one line")
    setBodyHeight(body, 1)
    await trigger(body)
    expect(toggleButton()).toBeNull()
  })
})
