// @vitest-environment jsdom
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { IssueActivityItemDto } from "../src/client/contract/index.ts"
import { ActivityAskCard } from "../src/client/detail/activity/ActivityAskCard.tsx"
import { ActivityClampedText } from "../src/client/detail/activity/ActivityClampedText.tsx"
import { ActivityCommentCard } from "../src/client/detail/activity/ActivityCommentCard.tsx"
import { activityEntryOf, type ActivityViewEntry } from "../src/client/detail/activity/activity-view-model.ts"
import { createTranslator } from "../src/client/locale.ts"
import { installDomShims, triggerResizeObservers } from "./dom-env.ts"

const t = createTranslator()
const AT = Date.UTC(2026, 11, 20, 8, 0)
const NOW = AT + 2 * 60_000

function item(kind: string, id: string, payload: Record<string, unknown>): IssueActivityItemDto {
  return {
    id,
    source: "matter",
    kind,
    eventType: `${kind}/created`,
    seq: 1,
    actorId: "owner",
    at: AT,
    payloadJson: JSON.stringify(payload),
  }
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  installDomShims()
  vi.spyOn(window, "getComputedStyle").mockReturnValue({ lineHeight: "19px" } as CSSStyleDeclaration)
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
    for (let index = 0; index < 4; index += 1) await Promise.resolve()
  })
}

/**
 * Full pointer sequence as a browser sends it for one click. The pointerdown
 * flush lets capture-phase listeners commit before later events fire.
 */
async function pointerClick(element: Element | null | undefined): Promise<void> {
  expect(element).toBeTruthy()
  await act(async () => {
    element?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }))
    element?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }))
  })
  await flush()
  await act(async () => {
    element?.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, cancelable: true, button: 0 }))
    element?.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0 }))
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }))
  })
  await flush()
}

async function render(node: ReactNode): Promise<void> {
  await act(async () => { root.render(node) })
  await flush()
}

async function makeClamped(body: HTMLElement, lines = 6): Promise<void> {
  Object.defineProperty(body, "scrollHeight", { configurable: true, get: () => lines * 19 })
  await act(async () => { triggerResizeObservers(body) })
  await flush()
}

describe("activity card pointer interactions", () => {
  it("dispatches the full pointer sequence for the clamp toggle and changes state once", async () => {
    await render(<ActivityClampedText text={"line 1\nline 2\nline 3\nline 4\nline 5\nline 6"} t={t} variant="underlined" />)
    const body = container.querySelector<HTMLElement>("div[id]")
    expect(body).toBeTruthy()
    await makeClamped(body as HTMLElement)
    const toggle = container.querySelector<HTMLButtonElement>("[data-activity-clamp-toggle]")
    expect(toggle).toBeTruthy()
    expect(toggle?.getAttribute("aria-expanded")).toBe("false")

    const events: string[] = []
    const record = (event: Event): void => { events.push(event.type) }
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
      document.addEventListener(type, record, true)
    }
    await pointerClick(toggle)
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
      document.removeEventListener(type, record, true)
    }
    expect(events).toEqual(["pointerdown", "mousedown", "pointerup", "mouseup", "click"])
    expect(toggle?.getAttribute("aria-expanded")).toBe("true")
    expect(toggle?.textContent).toContain(t("activityShowLess"))
    expect(body?.hasAttribute("data-activity-clamped")).toBe(false)
  })

  it("toggles a clamped comment card with the full pointer sequence", async () => {
    const entry = activityEntryOf(item("comment", "matter:activity:c1", {
      md: "line 1\nline 2\nline 3\nline 4\nline 5\nline 6",
    }), { t }) as ActivityViewEntry
    await render(<ActivityCommentCard entry={entry} t={t} now={NOW} />)
    const body = container.querySelector<HTMLElement>("div[id]")
    expect(body).toBeTruthy()
    await makeClamped(body as HTMLElement)
    const toggle = container.querySelector<HTMLButtonElement>("[data-activity-clamp-toggle]")
    expect(toggle?.dataset["variant"]).toBe("underlined")
    await pointerClick(toggle)
    expect(toggle?.getAttribute("aria-expanded")).toBe("true")
    expect(body?.hasAttribute("data-activity-clamped")).toBe(false)
    await pointerClick(toggle)
    expect(toggle?.getAttribute("aria-expanded")).toBe("false")
    expect(body?.hasAttribute("data-activity-clamped")).toBe(true)
  })

  it("expands an answered ask summary with the full pointer sequence", async () => {
    const entry = activityEntryOf(item("ask", "matter:activity:a1", {
      question: "Which path?",
      steps: [{ question: "Which path?", answer: "A" }],
      total: 1,
      answeredCount: 1,
      state: "answered",
    }), { t }) as ActivityViewEntry
    await render(<ActivityAskCard entry={entry} t={t} now={NOW} />)
    const summary = container.querySelector<HTMLButtonElement>("[data-activity-ask-summary]")
    expect(summary).toBeTruthy()
    const bodyId = summary?.getAttribute("aria-controls") ?? ""
    expect(document.getElementById(bodyId)?.hasAttribute("hidden")).toBe(true)
    await pointerClick(summary)
    expect(container.querySelector("[data-activity-ask-summary]")).toBeNull()
    expect(document.getElementById(bodyId)?.hasAttribute("hidden")).toBe(false)
    expect(document.getElementById(bodyId)?.textContent).toContain("A")
  })
})
