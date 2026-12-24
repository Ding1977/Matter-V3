// @vitest-environment jsdom
import { act, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { MatterIssueSource } from "../src/client/contract/index.ts"
import { createTranslator } from "../src/client/locale.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import { ColorPicker } from "../src/client/components/ColorPicker.tsx"
import { LabelsPicker } from "../src/client/components/LabelsPicker.tsx"
import { useLabelCatalog } from "../src/client/components/useLabelCatalog.ts"
import { IssueDetailView } from "../src/client/views/IssueDetailView.tsx"
import { LABEL_COLORS } from "@matter/vocab"
import { labelColorFor } from "../src/client/domain/labels.ts"
import { installDomShims } from "./dom-env.ts"

const t = createTranslator()
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  installDomShims()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  document.body.querySelectorAll('[role="dialog"]').forEach((node) => { node.remove() })
  vi.restoreAllMocks()
})

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

async function click(element: Element | null | undefined): Promise<void> {
  expect(element).toBeTruthy()
  await act(async () => { element?.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
}

async function fill(input: HTMLInputElement | null | undefined, value: string): Promise<void> {
  expect(input).toBeTruthy()
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set
    setter?.call(input, value)
    input?.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

/** Full browser pointer sequence; DSH Menu items need pointerdown before click. */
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

function searchInput(): HTMLInputElement | null {
  return document.querySelector<HTMLInputElement>('input[role="searchbox"][aria-label="搜索选项…"]')
}

function menuItem(text: string): HTMLButtonElement | undefined {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'))
    .find(button => button.textContent?.trim() === text)
}

function hasCreateItem(): boolean {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'))
    .some(button => (button.textContent ?? "").trim().startsWith("新建「"))
}

describe("label system controls", () => {
  it("picks colors only from the shared system palette with no free-form hex input", async () => {
    const onChange = vi.fn()
    await act(async () => { root.render(<ColorPicker label={t("labelColorLabel")} value="blue" t={t} onChange={onChange} />) })
    await click(container.querySelector('button[aria-label="颜色"]'))
    const swatches = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"][aria-label="颜色"] button'))
    expect(swatches).toHaveLength(LABEL_COLORS.length)
    expect(document.body.querySelector('[role="dialog"] input')).toBeNull()
    expect(swatches.find(button => button.getAttribute("aria-label") === "蓝")?.getAttribute("aria-pressed")).toBe("true")
    await click(swatches.find(button => button.getAttribute("aria-label") === "红"))
    expect(onChange).toHaveBeenCalledWith("red")
  })

  it("groups system and custom labels, creates a colored custom label and archives it without touching issue values", async () => {
    const sample = createSampleIssueSource()
    const calls: string[] = []
    const source: MatterIssueSource = {
      ...sample,
      listLabels: () => { calls.push("list"); return sample.listLabels!() },
      createLabel: (request) => { calls.push("create"); return sample.createLabel!(request) },
      updateLabel: (request) => { calls.push("update"); return sample.updateLabel!(request) },
      deleteLabel: (request) => { calls.push("delete"); return sample.deleteLabel!(request) },
    }
    function Harness(): React.ReactNode {
      const [selected, setSelected] = useState<readonly string[]>([])
      const catalog = useLabelCatalog(source)
      const [open, setOpen] = useState(false)
      return (
        <LabelsPicker
          source={source}
          value={selected}
          onChange={setSelected}
          customLabels={catalog.labels}
          onCustomLabelsChange={catalog.setLabels}
          t={t}
          open={open}
          onOpenChange={setOpen}
          triggerLabel={t("field_labels")}
        />
      )
    }
    await act(async () => { root.render(<Harness />) })
    await flush()
    expect(calls).toContain("list")
    await click(container.querySelector('button[aria-label="标签"]'))
    await flush()
    const menuText = document.querySelector('[role="menu"]')?.textContent ?? ""
    expect(menuText).toContain(t("labelSystemGroup"))
    expect(menuText).toContain("阻塞")

    await click(Array.from(document.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')).find(b => b.textContent?.trim() === "阻塞"))
    await flush()
    expect(container.querySelector('button[aria-label="标签"]')?.textContent).toContain("阻塞")

    await click(Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent?.trim() === t("labelManage")))
    await flush()
    const manager = document.body.querySelector<HTMLElement>('[role="dialog"][aria-label="管理标签"]')
    expect(manager).toBeTruthy()
    const listBefore = await source.listLabels!()
    expect(listBefore.some(label => label.name === "客户端")).toBe(true)

    await fill(manager?.querySelector('input[aria-label="新标签名称"]'), "发布")
    await click(manager?.querySelector<HTMLButtonElement>('button[aria-label="颜色"]'))
    await flush()
    await click(document.body.querySelector<HTMLButtonElement>('[role="dialog"][aria-label="颜色"] button[aria-label="红"]'))
    await act(async () => { manager?.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })) })
    await flush()
    const listAfter = await source.listLabels!()
    const created = listAfter.find(label => label.name === "发布")
    expect(created).toMatchObject({ color: "red", archived: false })
    expect(manager?.textContent).toContain("发布")

    const deleteButton = manager?.querySelector<HTMLButtonElement>(`button[aria-label="${t("labelDelete")} 发布"]`)
    await click(deleteButton)
    await flush()
    const archived = (await source.listLabels!()).find(label => label.name === "发布")
    expect(archived?.archived).toBe(true)
    expect(manager?.textContent).not.toContain("发布")
    const issues = await sample.list()
    expect(issues.some(issue => issue.labels.includes("发布"))).toBe(false)
    expect(calls).toEqual(expect.arrayContaining(["create", "delete"]))
  })
})

describe("inline custom label creation", () => {
  it("offers an inline create row for a new query, creates it, adds it to the catalog and selects it while keeping the menu open", async () => {
    const sample = createSampleIssueSource()
    const initial = await sample.listLabels!()
    const createCalls: unknown[] = []
    const createLabel = vi.fn(async (request: { name: string; color: string }) => {
      createCalls.push(request)
      return sample.createLabel!(request)
    })
    const source: MatterIssueSource = { ...sample, createLabel }
    function Harness(): React.ReactNode {
      const [selected, setSelected] = useState<readonly string[]>([])
      const catalog = useLabelCatalog(source)
      const [open, setOpen] = useState(true)
      return (
        <>
          <LabelsPicker
            source={source}
            value={selected}
            onChange={setSelected}
            customLabels={catalog.labels}
            onCustomLabelsChange={catalog.setLabels}
            t={t}
            open={open}
            onOpenChange={setOpen}
            triggerLabel={t("field_labels")}
          />
          <span data-testid="selected">{selected.join(",")}</span>
          <span data-testid="catalog">{catalog.labels.map(label => label.name).join(",")}</span>
        </>
      )
    }
    await act(async () => { root.render(<Harness />) })
    await flush()
    await flush()

    expect(hasCreateItem()).toBe(false)
    await fill(searchInput(), "新标签A")
    await flush()
    const createRow = menuItem("新建「新标签A」")
    expect(createRow).toBeTruthy()
    await pointerClick(createRow)
    await flush()
    await flush()

    expect(createLabel).toHaveBeenCalledWith({ name: "新标签A", color: labelColorFor("新标签A", initial) })
    expect(createCalls).toHaveLength(1)
    expect(container.querySelector('[data-testid="catalog"]')?.textContent).toContain("新标签A")
    expect(container.querySelector('[data-testid="selected"]')?.textContent).toBe("新标签A")
    expect(container.querySelector('button[aria-label="标签"]')?.textContent).toContain("新标签A")
    expect(document.querySelector('[role="menu"]')).toBeTruthy()
    expect(menuItem("新标签A")).toBeTruthy()
  })

  it("shows an alert and leaves the selection unchanged when inline creation fails", async () => {
    const createLabel = vi.fn(() => Promise.reject(new Error("boom")))
    const sample = createSampleIssueSource()
    const source: MatterIssueSource = { ...sample, createLabel }
    function Harness(): React.ReactNode {
      const [selected, setSelected] = useState<readonly string[]>([])
      const catalog = useLabelCatalog(source)
      const [open, setOpen] = useState(true)
      return (
        <>
          <LabelsPicker
            source={source}
            value={selected}
            onChange={setSelected}
            customLabels={catalog.labels}
            onCustomLabelsChange={catalog.setLabels}
            t={t}
            open={open}
            onOpenChange={setOpen}
            triggerLabel={t("field_labels")}
          />
          <span data-testid="selected">{selected.join(",")}</span>
          <span data-testid="catalog">{catalog.labels.map(label => label.name).join(",")}</span>
        </>
      )
    }
    await act(async () => { root.render(<Harness />) })
    await flush()
    await flush()

    await fill(searchInput(), "坏标签")
    await flush()
    await pointerClick(menuItem("新建「坏标签」"))
    await flush()
    await flush()

    expect(createLabel).toHaveBeenCalledTimes(1)
    const alert = document.body.querySelector<HTMLElement>('[role="alert"]')
    expect(alert?.textContent).toContain(t("labelCreateFailed"))
    expect(container.querySelector('[data-testid="selected"]')?.textContent).toBe("")
    expect(container.querySelector('[data-testid="catalog"]')?.textContent).not.toContain("坏标签")
    expect(document.querySelector('[role="menu"]')).toBeTruthy()
  })

  it("hides the create row for empty queries, existing names and sources without createLabel", async () => {
    const sample = createSampleIssueSource()
    const source: MatterIssueSource = { ...sample }
    function Harness(): React.ReactNode {
      const [selected, setSelected] = useState<readonly string[]>([])
      const catalog = useLabelCatalog(source)
      const [open, setOpen] = useState(true)
      return (
        <LabelsPicker
          source={source}
          value={selected}
          onChange={setSelected}
          customLabels={catalog.labels}
          onCustomLabelsChange={catalog.setLabels}
          t={t}
          open={open}
          onOpenChange={setOpen}
          triggerLabel={t("field_labels")}
        />
      )
    }
    await act(async () => { root.render(<Harness />) })
    await flush()
    await flush()
    expect(hasCreateItem()).toBe(false)

    await fill(searchInput(), "客户端")
    await flush()
    expect(menuItem("客户端")).toBeTruthy()
    expect(hasCreateItem()).toBe(false)

    await fill(searchInput(), "阻塞")
    await flush()
    expect(menuItem("阻塞")).toBeTruthy()
    expect(hasCreateItem()).toBe(false)

    const noCreate: MatterIssueSource = { ...sample, createLabel: undefined }
    function NoPermissionHarness(): React.ReactNode {
      const [selected, setSelected] = useState<readonly string[]>([])
      const catalog = useLabelCatalog(noCreate)
      const [open, setOpen] = useState(true)
      return (
        <LabelsPicker
          source={noCreate}
          value={selected}
          onChange={setSelected}
          customLabels={catalog.labels}
          onCustomLabelsChange={catalog.setLabels}
          t={t}
          open={open}
          onOpenChange={setOpen}
          triggerLabel={t("field_labels")}
        />
      )
    }
    await act(async () => { root.render(<NoPermissionHarness />) })
    await flush()
    await flush()
    await fill(searchInput(), "新标签B")
    await flush()
    expect(hasCreateItem()).toBe(false)
    expect(menuItem("新建「新标签B」")).toBeUndefined()
    expect(Array.from(document.querySelectorAll("button")).some(button => button.textContent?.trim() === t("labelManage"))).toBe(false)
  })

  it("does not send a create request while options are disabled", async () => {
    const sample = createSampleIssueSource()
    const createLabel = vi.fn(async (request: { name: string; color: string }) => sample.createLabel!(request))
    const source: MatterIssueSource = { ...sample, createLabel }
    function Harness(): React.ReactNode {
      const [selected, setSelected] = useState<readonly string[]>([])
      const catalog = useLabelCatalog(source)
      const [open, setOpen] = useState(true)
      return (
        <LabelsPicker
          source={source}
          value={selected}
          onChange={setSelected}
          customLabels={catalog.labels}
          onCustomLabelsChange={catalog.setLabels}
          t={t}
          open={open}
          onOpenChange={setOpen}
          triggerLabel={t("field_labels")}
          optionsDisabled
        />
      )
    }
    await act(async () => { root.render(<Harness />) })
    await flush()
    await flush()
    await fill(searchInput(), "新标签C")
    await flush()
    const row = menuItem("新建「新标签C」")
    if (row !== undefined) await pointerClick(row)
    await flush()
    expect(createLabel).not.toHaveBeenCalled()
  })
})

describe("detail property pickers", () => {
  it("colors the selected type capsule like its menu option and saves area/label toggles immediately", async () => {
    const source = createSampleIssueSource()
    await act(async () => { root.render(<IssueDetailView source={source} t={t} issueId="ISS-18" />) })
    await flush()
    await flush()

    const typeTrigger = container.querySelector<HTMLButtonElement>('button[aria-label="编辑类型"]')
    expect(typeTrigger).toBeTruthy()
    const typeLabel = typeTrigger?.textContent?.trim() ?? ""
    const triggerDot = container.querySelector<HTMLElement>('[data-prop="type"] [class*="dot"]')?.getAttribute("style")
    await click(typeTrigger)
    await flush()
    const typeItem = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'))
      .find(button => button.textContent?.trim() === typeLabel)
    expect(typeItem).toBeTruthy()
    expect(typeItem?.querySelector<HTMLElement>('[style*="background"]')?.getAttribute("style")).toBe(triggerDot)
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })) })
    await flush()

    await click(container.querySelector('button[aria-label="编辑领域"]'))
    await flush()
    let menu = document.body.querySelector<HTMLElement>('[role="menu"]')
    expect(menu).toBeTruthy()
    expect(Array.from(menu?.querySelectorAll("button") ?? []).some(button => button.textContent?.trim() === t("save"))).toBe(false)
    await click(Array.from(menu?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]') ?? [])
      .find(button => button.textContent?.trim() === "architecture"))
    await flush()
    await flush()
    expect(container.querySelector('[data-prop="areas"]')?.textContent).toContain("architecture")
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })) })
    await flush()

    await click(container.querySelector('button[aria-label="编辑标签"]'))
    await flush()
    menu = document.body.querySelector<HTMLElement>('[role="menu"]')
    expect(menu).toBeTruthy()
    expect(Array.from(menu?.querySelectorAll("button") ?? []).some(button => button.textContent?.trim() === t("save"))).toBe(false)
    await click(Array.from(menu?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]') ?? [])
      .find(button => button.textContent?.trim() === "阻塞"))
    await flush()
    await flush()
    expect(container.querySelector('[data-prop="labels"]')?.textContent).toContain("阻塞")
  })
})
