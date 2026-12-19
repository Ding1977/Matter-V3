// @vitest-environment jsdom
import { act, useEffect } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  RightRail, RightRailLayout, RightRailToggle, useRightRail,
  railNeedsOverlay,
  type RightRailController, type RightRailLabels, type RightRailTab, type UseRightRailOptions,
} from "../src/index.tsx"

const labels: RightRailLabels = {
  expandAria: "Open right sidebar",
  collapseAria: "Collapse right sidebar",
  tabsAria: "Right sidebar tabs",
  emptyTitle: "Choose a session",
  emptyBody: "Select a session first.",
}

let container: HTMLDivElement
let root: Root
let latestRail: RightRailController | undefined

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

beforeEach(() => {
  window.localStorage.clear()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  latestRail = undefined
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  container.remove()
  latestRail = undefined
})

function Probe(props: {
  readonly tabs: readonly RightRailTab[]
  readonly options?: UseRightRailOptions
  readonly minMainWidth?: number
}) {
  const rail = useRightRail(props.options)
  latestRail = rail
  return (
    <RightRailLayout
      rail={rail}
      minMainWidth={props.minMainWidth}
      railElement={<RightRail rail={rail} tabs={props.tabs} labels={labels} />}
    >
      <button type="button" data-testid="open-details" onClick={() => { rail.openTab("details") }}>open details</button>
      <RightRailToggle rail={rail} labels={labels} />
    </RightRailLayout>
  )
}

const tabs: readonly RightRailTab[] = [
  { id: "overview", title: "Overview", content: <p>overview body</p> },
  { id: "details", title: "Details", content: <p>details body</p> },
]

function buttonByText(text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find(button => button.textContent?.includes(text) || button.getAttribute("aria-label") === text)
  if (found === undefined) throw new Error(`No button containing ${text}`)
  return found
}

function tabByText(text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll<HTMLButtonElement>("[role=tab]")]
    .find(button => button.textContent?.includes(text))
  if (found === undefined) throw new Error(`No tab containing ${text}`)
  return found
}

async function click(element: HTMLElement): Promise<void> {
  await act(async () => { element.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
}

describe("Matter RightRail", () => {
  it("starts closed with zero-width layout semantics and an accessible header toggle", async () => {
    await act(async () => { root.render(<Probe tabs={tabs} />) })
    const rail = container.querySelector<HTMLElement>("[data-matter-right-rail]")
    const toggle = container.querySelector<HTMLButtonElement>("[data-right-rail-toggle]")
    expect(rail?.hidden).toBe(true)
    expect(toggle?.getAttribute("aria-expanded")).toBe("false")
    expect(toggle?.getAttribute("aria-controls")).toBe(rail?.id)
    expect(toggle?.getAttribute("aria-label")).toBe(labels.expandAria)
    expect(container.querySelector("[data-matter-right-rail-frame]")).not.toBeNull()
    expect((container.querySelector("[data-matter-right-rail-frame]") as HTMLElement).style.getPropertyValue("--matter-right-rail-width"))
      .toBe("360px")
    expect(container.querySelector("[role=tablist]")?.getAttribute("aria-label")).toBe(labels.tabsAria)
  })

  it("opens from the main-header toggle, switches tabs by click and keyboard, and collapses from the strip", async () => {
    await act(async () => { root.render(<Probe tabs={tabs} />) })
    const toggle = container.querySelector<HTMLButtonElement>("[data-right-rail-toggle]")!
    await click(toggle)

    const rail = container.querySelector<HTMLElement>("[data-matter-right-rail]")!
    expect(rail.hidden).toBe(false)
    expect(toggle.disabled).toBe(true)
    expect(toggle.dataset.open).toBe("true")
    expect(tabByText("Overview").getAttribute("aria-selected")).toBe("true")
    expect(document.activeElement).toBe(tabByText("Overview"))

    await click(tabByText("Details"))
    expect(tabByText("Details").getAttribute("aria-selected")).toBe("true")
    expect(tabByText("Details").getAttribute("tabindex")).toBe("0")
    expect(tabByText("Overview").getAttribute("tabindex")).toBe("-1")
    const controls = tabByText("Details").getAttribute("aria-controls")
    const detailsPanel = [...container.querySelectorAll<HTMLElement>("[role=tabpanel]")]
      .find(panel => panel.id === controls)
    expect(detailsPanel?.hidden).toBe(false)
    expect(detailsPanel?.textContent).toBe("details body")

    await click(tabByText("Overview"))
    const overviewTab = tabByText("Overview")
    overviewTab.focus()
    await act(async () => {
      overviewTab.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }))
    })
    expect(document.activeElement).toBe(tabByText("Details"))
    // Manual activation: moving focus does not select.
    expect(tabByText("Overview").getAttribute("aria-selected")).toBe("true")
    await act(async () => {
      tabByText("Details").dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }))
    })
    expect(document.activeElement).toBe(tabByText("Details"))
    await act(async () => {
      tabByText("Details").dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }))
    })
    expect(document.activeElement).toBe(tabByText("Overview"))
    // Enter on the focused tab is the native button click; simulate it through click.
    await click(tabByText("Details"))

    await click(buttonByText("Collapse right sidebar"))
    expect(rail.hidden).toBe(true)
    expect(toggle.disabled).toBe(false)
    expect(document.activeElement).toBe(toggle)
    await click(toggle)
    expect(rail.hidden).toBe(false)
    expect(tabByText("Details").getAttribute("aria-selected")).toBe("true")
    expect(document.activeElement).toBe(tabByText("Details"))
  })

  it("opens and selects a tab through the controller, without global state", async () => {
    await act(async () => { root.render(<Probe tabs={tabs} />) })
    await click(container.querySelector<HTMLButtonElement>("[data-testid=open-details]")!)
    expect(container.querySelector<HTMLElement>("[data-matter-right-rail]")?.hidden).toBe(false)
    expect(tabByText("Details").getAttribute("aria-selected")).toBe("true")
    expect(latestRail?.open).toBe(true)
    expect(latestRail?.activeTabId).toBe("details")
  })

  it("shows caller-owned empty copy with no tabs and keeps the collapse control", async () => {
    await act(async () => { root.render(<Probe tabs={[]} options={{ defaultOpen: true }} />) })
    const rail = container.querySelector<HTMLElement>("[data-matter-right-rail]")!
    expect(rail.hidden).toBe(false)
    expect(container.querySelector("[role=tablist]")).toBeNull()
    expect(rail.textContent).toContain("Choose a session")
    expect(rail.textContent).toContain("Select a session first.")
    await click(buttonByText("Collapse right sidebar"))
    expect(rail.hidden).toBe(true)
  })

  it("falls back to the first available tab when the requested active tab disappears", async () => {
    await act(async () => { root.render(<Probe tabs={tabs} options={{ defaultTab: "details" }} />) })
    expect(tabByText("Details").getAttribute("aria-selected")).toBe("true")
    await act(async () => { root.render(<Probe tabs={[tabs[0]!]} options={{ defaultTab: "details" }} />) })
    expect(tabByText("Overview").getAttribute("aria-selected")).toBe("true")
  })

  it("clamps width, persists a page-scoped rail through storageKey, and restores it", async () => {
    const firstOptions: UseRightRailOptions = {
      storageKey: "matter.test.rail.v1", defaultWidth: 9999, minWidth: 300, maxWidth: 520, defaultOpen: false,
    }
    await act(async () => { root.render(<Probe tabs={tabs} options={firstOptions} />) })
    expect(latestRail?.width).toBe(520)
    await click(container.querySelector<HTMLButtonElement>("[data-right-rail-toggle]")!)
    await act(async () => { latestRail?.setWidth(1) })
    expect(latestRail?.width).toBe(300)
    await act(async () => { latestRail?.setActiveTab("details") })
    await click(buttonByText("Collapse right sidebar"))
    const saved = JSON.parse(window.localStorage.getItem("matter.test.rail.v1") ?? "null") as unknown
    expect(saved).toEqual({ open: false, activeTabId: "details", width: 300 })
    expect(Object.keys(window.localStorage)).toEqual(["matter.test.rail.v1"])

    await act(async () => { root.unmount() })
    root = createRoot(container)
    await act(async () => { root.render(<Probe tabs={tabs} options={firstOptions} />) })
    expect(latestRail?.width).toBe(300)
    expect(latestRail?.activeTabId).toBe("details")
    expect(latestRail?.open).toBe(false)
    await click(container.querySelector<HTMLButtonElement>("[data-right-rail-toggle]")!)
    expect(tabByText("Details").getAttribute("aria-selected")).toBe("true")
  })

  it("marks its scroll containers while scrolling and clears the reveal after the idle window", async () => {
    vi.useFakeTimers()
    try {
      await act(async () => { root.render(<Probe tabs={tabs} options={{ defaultOpen: true }} />) })
      const main = container.querySelector<HTMLElement>("[data-matter-right-rail-frame] > div > div")!
      const rail = container.querySelector<HTMLElement>("[data-matter-right-rail]")!
      const body = rail.children[1] as HTMLElement
      expect(main.dataset.scrolling).toBeUndefined()
      expect(body.dataset.scrolling).toBeUndefined()

      await act(async () => { main.dispatchEvent(new Event("scroll")) })
      expect(main.dataset.scrolling).toBe("true")
      await act(async () => { vi.advanceTimersByTime(899) })
      expect(main.dataset.scrolling).toBe("true")
      await act(async () => { vi.advanceTimersByTime(1) })
      expect(main.dataset.scrolling).toBeUndefined()

      await act(async () => { body.dispatchEvent(new Event("scroll")) })
      expect(body.dataset.scrolling).toBe("true")
      await act(async () => { vi.advanceTimersByTime(500) })
      await act(async () => { body.dispatchEvent(new Event("scroll")) })
      await act(async () => { vi.advanceTimersByTime(500) })
      expect(body.dataset.scrolling).toBe("true")
      await act(async () => { vi.advanceTimersByTime(400) })
      expect(body.dataset.scrolling).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it("supports a single quiet tab and keeps the collapse button outside the tab list", async () => {
    await act(async () => { root.render(<Probe tabs={[tabs[0]!]} options={{ defaultOpen: true }} />) })
    const onlyTab = tabByText("Overview")
    expect(onlyTab.getAttribute("aria-selected")).toBe("true")
    expect(onlyTab.getAttribute("tabindex")).toBe("0")
    const tablist = container.querySelector("[role=tablist]")!
    expect(tablist.contains(buttonByText("Collapse right sidebar"))).toBe(false)
    expect(container.querySelector("[role=tabpanel]")?.getAttribute("aria-labelledby")).toBe(onlyTab.id)
  })

  it("gives two pages independent rail state so one cannot control another feature", async () => {
    await act(async () => {
      root.render(
        <>
          <Probe tabs={tabs} />
          <Probe tabs={tabs} />
        </>,
      )
    })
    const frames = [...container.querySelectorAll<HTMLElement>("[data-matter-right-rail-frame]")]
    expect(frames).toHaveLength(2)
    const firstRail = frames[0]!.querySelector<HTMLElement>("[data-matter-right-rail]")!
    const secondRail = frames[1]!.querySelector<HTMLElement>("[data-matter-right-rail]")!
    expect(firstRail.hidden).toBe(true)
    expect(secondRail.hidden).toBe(true)
    await click(frames[0]!.querySelector<HTMLButtonElement>("[data-right-rail-toggle]")!)
    expect(firstRail.hidden).toBe(false)
    expect(secondRail.hidden).toBe(true)
    await click(frames[1]!.querySelector<HTMLButtonElement>("[data-right-rail-toggle]")!)
    expect(secondRail.hidden).toBe(false)
    expect(firstRail.hidden).toBe(false)
    expect(firstRail.id).not.toBe(secondRail.id)
  })

  it("chooses push or overlay from the frame width, actual rail width, and minimum main width", () => {
    expect(railNeedsOverlay(0, 360)).toBe(false)
    expect(railNeedsOverlay(900, 340, 390)).toBe(false)
    expect(railNeedsOverlay(900, 520, 390)).toBe(true)
    expect(railNeedsOverlay(910, 520, 390)).toBe(false)
    expect(railNeedsOverlay(689, 300)).toBe(true)
    expect(railNeedsOverlay(690, 300)).toBe(false)
  })

  it("makes main inert and aria-hidden only while an overlay rail covers it", async () => {
    const original = HTMLElement.prototype.getBoundingClientRect
    HTMLElement.prototype.getBoundingClientRect = function () {
      if (this.hasAttribute("data-matter-right-rail-frame")) {
        return { width: 390, height: 844, x: 0, y: 0, top: 0, left: 0, right: 390, bottom: 844, toJSON: () => ({}) } as DOMRect
      }
      return original.call(this)
    }
    try {
      await act(async () => { root.render(<Probe tabs={tabs} />) })
      const frame = container.querySelector<HTMLElement>("[data-matter-right-rail-frame]")!
      const main = frame.querySelector<HTMLElement>("[data-matter-right-rail-frame] > div > div")!
      expect(frame.dataset.matterRailMode).toBe("overlay")
      expect(main.hasAttribute("inert")).toBe(false)
      expect(main.hasAttribute("aria-hidden")).toBe(false)
      await click(frame.querySelector<HTMLButtonElement>("[data-right-rail-toggle]")!)
      expect(frame.dataset.matterRailMode).toBe("overlay")
      expect(main.hasAttribute("inert")).toBe(true)
      expect(main.getAttribute("aria-hidden")).toBe("true")
      await click(buttonByText("Collapse right sidebar"))
      expect(main.hasAttribute("inert")).toBe(false)
      expect(main.hasAttribute("aria-hidden")).toBe(false)
    } finally {
      HTMLElement.prototype.getBoundingClientRect = original
    }
  })

  it("unmounts ordinary bodies on close and keeps only keepMounted bodies mounted", async () => {
    const log: string[] = []
    function Tracked(props: { readonly id: string }) {
      useEffect(() => {
        log.push(`mount:${props.id}`)
        return () => { log.push(`unmount:${props.id}`) }
      }, [props.id])
      return <p>{props.id} body</p>
    }
    const plainTabs: readonly RightRailTab[] = [
      { id: "overview", title: "Overview", content: <Tracked id="plain" /> },
      { id: "details", title: "Details", content: <Tracked id="details" /> },
    ]
    await act(async () => { root.render(<Probe tabs={plainTabs} options={{ defaultOpen: true }} />) })
    expect(log).toEqual(["mount:plain"])
    await click(buttonByText("Collapse right sidebar"))
    expect(log).toContain("unmount:plain")
    expect(container.textContent).not.toContain("plain body")
    await click(container.querySelector<HTMLButtonElement>("[data-right-rail-toggle]")!)
    expect(log.filter(item => item === "mount:plain")).toHaveLength(2)

    await act(async () => { root.unmount() })
    root = createRoot(container)
    log.length = 0
    const retained: readonly RightRailTab[] = [
      { id: "overview", title: "Overview", content: <Tracked id="kept" />, keepMounted: true },
    ]
    await act(async () => { root.render(<Probe tabs={retained} options={{ defaultOpen: true }} />) })
    expect(log).toEqual(["mount:kept"])
    await click(buttonByText("Collapse right sidebar"))
    expect(log).toEqual(["mount:kept"])
    expect(container.textContent).toContain("kept body")
    await click(container.querySelector<HTMLButtonElement>("[data-right-rail-toggle]")!)
    expect(log).toEqual(["mount:kept"])
  })
})
