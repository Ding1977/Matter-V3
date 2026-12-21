// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { DetailWidthSetting } from "../src/client/detail/DetailWidthSetting.tsx"
import { createTranslator } from "../src/client/locale.ts"
import { DETAIL_WIDTH_STORAGE_KEY, DETAIL_WIDTH_LEGACY_KEY } from "../src/client/views/useDetailWidth.ts"

const t = createTranslator()

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.localStorage.clear()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
})

function render(): void {
  act(() => { root.render(<DetailWidthSetting t={t} />) })
}

function option(tier: string): HTMLButtonElement {
  const button = container.querySelector<HTMLButtonElement>(`[data-width-tier="${tier}"]`)
  if (button === null) throw new Error(`missing width tier ${tier}`)
  return button
}

describe("DetailWidthSetting", () => {
  it("shows all three tiers with the default selected", () => {
    render()
    expect(container.querySelectorAll("[data-width-tier]").length).toBe(3)
    expect(option("wide").getAttribute("aria-pressed")).toBe("true")
    expect(option("narrow").getAttribute("aria-pressed")).toBe("false")
  })

  it("persists the selected tier and updates pressed state", () => {
    render()
    act(() => { option("narrow").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    expect(window.localStorage.getItem(DETAIL_WIDTH_STORAGE_KEY)).toBe("narrow")
    expect(option("narrow").getAttribute("aria-pressed")).toBe("true")
    expect(option("wide").getAttribute("aria-pressed")).toBe("false")
  })

  it("reads a legacy pixel width into the nearest tier", () => {
    window.localStorage.setItem(DETAIL_WIDTH_LEGACY_KEY, "500")
    render()
    expect(option("narrow").getAttribute("aria-pressed")).toBe("true")
  })
})
