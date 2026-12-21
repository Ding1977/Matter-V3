// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { DETAIL_VIEWS_STORAGE_KEY, readDetailViewsState } from "../src/client/detail/layout.ts"
import { createTranslator } from "../src/client/locale.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import { IssueDetailView } from "../src/client/views/IssueDetailView.tsx"
import { installDomShims } from "./dom-env.ts"

const t = createTranslator()
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  installDomShims()
  window.localStorage.clear()
  document.body.innerHTML = ""
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  document.body.innerHTML = ""
})

/** Let promises and effects settle inside act. */
async function flush(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 8; index += 1) await Promise.resolve()
  })
}

/** Set one controlled input's value and dispatch input. */
async function fill(input: Element | null | undefined, value: string): Promise<void> {
  expect(input).toBeTruthy()
  if (!(input instanceof HTMLInputElement)) return
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

/** Native click that runs activation behavior (form submit). */
async function nativeClick(element: Element | null | undefined): Promise<void> {
  expect(element).toBeTruthy()
  if (!(element instanceof HTMLElement)) return
  await act(async () => { element.click() })
}

/** Click one element inside act. */
async function click(element: Element | null | undefined): Promise<void> {
  expect(element).toBeTruthy()
  await act(async () => { element?.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
}

/** Press one key on the currently focused element. */
async function press(key: string, target: Element | null = document.activeElement): Promise<void> {
  expect(target).toBeTruthy()
  await act(async () => {
    target?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }))
  })
}

/** Render one sample issue detail through the real controller and property blocks. */
async function openIssue(issueId = "ISS-21"): Promise<void> {
  await act(async () => {
    root.render(<IssueDetailView source={createSampleIssueSource()} t={t} issueId={issueId} />)
  })
  await flush()
}

/** Property row menu trigger for one field key. */
function trigger(key: string): HTMLButtonElement | null {
  return container.querySelector<HTMLButtonElement>(`[data-property-menu-trigger="${key}"]`)
}

/** The open first-layer property menu. */
function menu(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('[role="menu"][data-property-menu]')
}

/** The open second-layer cascade panel. */
function cascade(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>("[data-property-cascade]")
}

/** Visible property keys in rendered row order. */
function fieldKeys(): string[] {
  return Array.from(container.querySelectorAll<HTMLElement>('[data-detail-block="properties"] [data-prop]'))
    .map((node) => node.getAttribute("data-prop") ?? "")
}

/** Find the menu item with the given data hook. */
function menuItem(name: string): HTMLButtonElement | null {
  return document.body.querySelector<HTMLButtonElement>(`[data-property-item="${name}"]`)
}

/** Find one visibility switch inside the open cascade panel. */
function visibilitySwitch(field: string): HTMLButtonElement | null {
  const label = t("propertyVisibilitySwitch", { field })
  return document.body.querySelector<HTMLButtonElement>(`[data-property-cascade="visibility"] button[role="switch"][aria-label="${label}"]`)
}

describe("detail property management", () => {
  it("picks a property icon from DSH system icons and Lucide, remembers recent icons and removes the override", async () => {
    await openIssue()
    await click(trigger("areas"))
    await click(menuItem("edit"))
    const editPanel = cascade()
    const iconButton = editPanel?.querySelector<HTMLButtonElement>('button[aria-label="更换图标"]')
    expect(iconButton).toBeTruthy()
    await click(iconButton)
    const picker = document.body.querySelector<HTMLElement>('[role="dialog"][aria-label="图标"]')
    expect(picker).toBeTruthy()
    expect(picker?.querySelector('[data-icon-group="system"]')).toBeTruthy()
    expect(picker?.querySelector('[data-icon-option="dsh:folder-open-outline"]')).toBeTruthy()
    expect(picker?.querySelector('[data-icon-group="people"]')).toBeTruthy()
    expect(picker?.querySelector('button[data-icon-option="lucide:Briefcase"]')).toBeTruthy()
    expect(Array.from(picker?.querySelectorAll("button") ?? []).find(button => button.textContent?.trim() === t("iconPickerRemove"))?.hasAttribute("disabled")).toBe(true)

    const search = picker?.querySelector<HTMLInputElement>('input[aria-label="筛选…"]')
    await fill(search, "folder")
    const folderOptions = Array.from(picker?.querySelectorAll<HTMLElement>("[data-icon-group] [data-icon-option]") ?? []).map(node => node.getAttribute("data-icon-option"))
    expect(folderOptions).toContain("dsh:folder-open-outline")
    await click(picker?.querySelector('[data-icon-option="dsh:folder-open-outline"]'))
    await flush()
    expect(window.localStorage.getItem("matter.ui-matter.property-icons.v1")).toContain("dsh:folder-open-outline")
    expect(trigger("areas")?.querySelector('svg[data-icon="dsw-icon-folder-open-outline-regular"]')).toBeTruthy()

    await click(cascade()?.querySelector('button[aria-label="更换图标"]'))
    const picker2 = document.body.querySelector<HTMLElement>('[role="dialog"][aria-label="图标"]')
    await fill(picker2?.querySelector<HTMLInputElement>('input[aria-label="筛选…"]'), "briefcase")
    expect(Array.from(picker2?.querySelectorAll<HTMLElement>("[data-icon-group] [data-icon-option]") ?? []).map(node => node.getAttribute("data-icon-option"))).toEqual(["lucide:Briefcase"])
    await click(picker2?.querySelector('[data-icon-option="lucide:Briefcase"]'))
    await flush()
    expect(window.localStorage.getItem("matter.ui-matter.property-icons.v1")).toContain("lucide:Briefcase")
    expect(trigger("areas")?.querySelector("svg")?.getAttribute("class") ?? "").toContain("lucide-briefcase")

    await click(cascade()?.querySelector('button[aria-label="更换图标"]'))
    const picker3 = document.body.querySelector<HTMLElement>('[role="dialog"][aria-label="图标"]')
    expect(picker3?.textContent).toContain(t("iconPickerRecent"))
    const remove = Array.from(picker3?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(button => button.textContent?.trim() === t("iconPickerRemove"))
    expect(remove?.disabled).toBe(false)
    await click(remove)
    await flush()
    expect(window.localStorage.getItem("matter.ui-matter.property-icons.v1")).not.toContain("Briefcase")
    expect(trigger("areas")?.querySelector('svg[data-icon="dsw-icon-folder-open-outline-regular"]')).toBeNull()
  })

  it("opens a two-layer property menu and cascades the edit panel to the right", async () => {
    await openIssue()
    await click(trigger("status"))
    const menuPanel = menu()
    expect(menuPanel).toBeTruthy()
    expect(menuPanel?.textContent).toContain(t("propertyEdit"))
    expect(menuPanel?.textContent).toContain(t("propertyVisibility"))
    expect(menuPanel?.textContent).toContain(t("propertyMoveDown"))
    expect(menuPanel?.textContent).not.toContain("重命名")
    expect(menuPanel?.textContent).not.toContain("删除")
    expect(cascade()).toBeNull()
    expect(document.activeElement).toBe(menuItem("edit"))

    await press("ArrowDown")
    expect(document.activeElement).toBe(menuItem("visibility"))
    await press("ArrowUp")
    expect(document.activeElement).toBe(menuItem("edit"))

    await click(menuItem("edit"))
    const editPanel = cascade()
    expect(editPanel?.getAttribute("data-property-cascade")).toBe("edit")
    expect(editPanel?.getAttribute("data-cascade-side")).toBe("right")
    expect(parseFloat(editPanel?.style.left ?? "0")).toBeGreaterThan(parseFloat(menuPanel?.style.left ?? "0"))
    expect(editPanel?.textContent).toContain(t("propertyType"))
    expect(editPanel?.textContent).toContain(t("propertyTypeStatus"))
    expect(editPanel?.textContent).toContain(t("propertyOptions"))
    expect(editPanel?.textContent).toContain(t("propertyTypeFixed"))
    expect(editPanel?.querySelector('[data-property-option="in_progress"]')).toBeTruthy()
    expect(menu()).toBeTruthy()

    await press("Escape")
    expect(cascade()).toBeNull()
    expect(menu()).toBeTruthy()
    expect(document.activeElement).toBe(menuItem("edit"))

    await press("Escape")
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(trigger("status"))
  })

  it("shows the no-options note for fields without a managed vocabulary", async () => {
    await openIssue()
    await click(trigger("labels"))
    await click(menuItem("edit"))
    expect(cascade()?.querySelector("[data-property-no-options]")?.textContent).toBe(t("propertyNoOptions"))
  })

  it("hides a property from the visibility cascade, persists it per view and restores it", async () => {
    await openIssue()
    await click(trigger("status"))
    await click(menuItem("visibility"))
    const visibility = cascade()
    expect(visibility?.getAttribute("data-property-cascade")).toBe("visibility")
    expect(visibility?.querySelectorAll("[data-property-visibility]")).toHaveLength(11)
    expect(visibilitySwitch(t("field_labels"))?.getAttribute("aria-checked")).toBe("true")

    await click(visibilitySwitch(t("field_labels")))
    expect(container.querySelector('[data-prop="labels"]')).toBeNull()
    expect(fieldKeys()).not.toContain("labels")
    expect(visibilitySwitch(t("field_labels"))?.getAttribute("aria-checked")).toBe("false")
    expect(readDetailViewsState().views[0]?.properties?.hidden).toEqual(["labels"])

    // Remounting the detail restores the per-view layout from storage.
    act(() => { root.unmount() })
    root = createRoot(container)
    await openIssue()
    expect(container.querySelector('[data-prop="labels"]')).toBeNull()

    await click(trigger("status"))
    await click(menuItem("visibility"))
    expect(visibilitySwitch(t("field_labels"))?.getAttribute("aria-checked")).toBe("false")
    await click(visibilitySwitch(t("field_labels")))
    expect(container.querySelector('[data-prop="labels"]')).toBeTruthy()
    expect(readDetailViewsState().views[0]?.properties).toBeUndefined()
  })

  it("moves a property down, resets the layout and restores registration order", async () => {
    await openIssue()
    expect(fieldKeys().slice(0, 3)).toEqual(["status", "priority", "type"])
    await click(trigger("status"))
    expect(menuItem("move-up")?.disabled).toBe(true)
    await click(menuItem("move-down"))
    expect(fieldKeys().slice(0, 3)).toEqual(["priority", "status", "type"])
    expect(readDetailViewsState().views[0]?.properties?.order?.slice(0, 3)).toEqual(["priority", "status", "type"])

    await click(trigger("status"))
    expect(menuItem("move-up")?.disabled).toBe(false)
    expect(menuItem("reset")).toBeTruthy()
    await click(menuItem("reset"))
    expect(fieldKeys().slice(0, 3)).toEqual(["status", "priority", "type"])
    expect(readDetailViewsState().views[0]?.properties).toBeUndefined()

    await click(trigger("status"))
    expect(menuItem("reset")).toBeNull()
  })

  it("opens the existing display panel from the custom layout action", async () => {
    await openIssue()
    await click(trigger("status"))
    await click(menuItem("custom-layout"))
    await flush()
    expect(menu()).toBeNull()
    expect(document.body.querySelector(`[role="dialog"][aria-label="${t("detailDisplay")}"]`)).toBeTruthy()
  })

  it("shows an empty state with a reset action when every property is hidden", async () => {
    const keys = ["status", "priority", "type", "assignees", "start", "due", "github", "project", "milestone", "labels", "areas"]
    window.localStorage.setItem(DETAIL_VIEWS_STORAGE_KEY, JSON.stringify({
      views: [{ id: "default", name: "", builtin: true, order: [], hidden: [], properties: { order: [], hidden: keys } }],
      activeViewId: "default",
    }))
    await openIssue()
    expect(fieldKeys()).toEqual([])
    const empty = container.querySelector<HTMLElement>("[data-property-all-hidden]")
    expect(empty?.textContent).toContain(t("propertyAllHidden"))
    await click(empty?.querySelector("button"))
    expect(fieldKeys().slice(0, 3)).toEqual(["status", "priority", "type"])
  })

  it("flips the cascade panel to the left when the right side has no room", async () => {
    const originalWidth = window.innerWidth
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 900 })
    try {
      await openIssue()
      const label = trigger("status")!
      label.getBoundingClientRect = () => ({
        left: 650, right: 700, top: 100, bottom: 122, width: 50, height: 22, x: 650, y: 100, toJSON: () => ({}),
      }) as DOMRect
      await click(label)
      await click(menuItem("edit"))
      const menuPanel = menu()!
      const editPanel = cascade()!
      expect(editPanel.getAttribute("data-cascade-side")).toBe("left")
      const menuLeft = parseFloat(menuPanel.style.left)
      const panelLeft = parseFloat(editPanel.style.left)
      const panelWidth = parseFloat(editPanel.style.width)
      expect(panelLeft + panelWidth).toBeLessThanOrEqual(menuLeft)
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth })
    }
  })

  it("stacks the cascade panel below the menu when the viewport has no side room", async () => {
    const originalWidth = window.innerWidth
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 420 })
    try {
      await openIssue()
      await click(trigger("status"))
      await click(menuItem("edit"))
      const editPanel = cascade()!
      expect(editPanel.getAttribute("data-cascade-side")).toBe("below")
      expect(parseFloat(editPanel.style.left)).toBe(8)
      expect(editPanel.style.width).toBe("404px")
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth })
    }
  })

  it("reorders properties by dragging the drag handle and with handle arrow keys", async () => {
    await openIssue()
    const handle = container.querySelector<HTMLButtonElement>('[data-property-drag-handle="status"]')
    expect(handle?.getAttribute("draggable")).toBe("true")
    expect(handle?.getAttribute("aria-label")).toBe(t("propertyDragHandle", { field: t("field_status") }))
    await click(handle)
    expect(menu()).toBeNull()
    const target = container.querySelector<HTMLElement>('[data-property-row-label="priority"]')

    const data = new Map<string, string>()
    const ghosts: Element[] = []
    const dataTransfer = {
      effectAllowed: "none",
      dropEffect: "none",
      get types() { return [...data.keys()] },
      setData: (type: string, value: string) => { data.set(type, value) },
      getData: (type: string) => data.get(type) ?? "",
      setDragImage: (element: Element) => { ghosts.push(element) },
    }
    const drag = async (element: Element | null, type: string): Promise<void> => {
      expect(element).toBeTruthy()
      await act(async () => {
        const event = new Event(type, { bubbles: true, cancelable: true })
        Object.defineProperty(event, "dataTransfer", { value: dataTransfer })
        element?.dispatchEvent(event)
      })
    }

    await drag(handle, "dragstart")
    expect(dataTransfer.getData("application/x-matter-property")).toBe("status")
    expect(container.querySelector('[data-property-row-label="status"]')?.getAttribute("data-property-dragging")).toBe("true")
    const ghost = ghosts[0]
    expect(ghost).toBeTruthy()
    expect(ghost?.getAttribute("aria-hidden")).toBe("true")
    expect(ghost?.hasAttribute("data-property-dragging")).toBe(false)
    expect(ghost?.querySelector<HTMLElement>("[data-property-drag-handle]")?.style.opacity).toBe("1")
    expect(ghost?.querySelector<HTMLElement>('[data-property-menu-trigger] > span:first-child')?.style.opacity).toBe("0")

    await drag(target, "dragover")
    expect(target?.getAttribute("data-property-drop-target")).toBe("true")
    await drag(target, "drop")
    expect(fieldKeys().slice(0, 3)).toEqual(["priority", "status", "type"])
    expect(readDetailViewsState().views[0]?.properties?.order?.slice(0, 3)).toEqual(["priority", "status", "type"])
    await drag(handle, "dragend")
    expect(ghost?.isConnected).toBe(false)
    expect(target?.getAttribute("data-property-drop-target")).toBeNull()

    // Focused handle arrow keys move the property without opening the menu.
    await act(async () => {
      handle?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }))
    })
    expect(fieldKeys().slice(0, 3)).toEqual(["priority", "type", "status"])
    expect(menu()).toBeNull()
  })

  it("places a dragged property before or after the row half under the pointer", async () => {
    await openIssue()
    const data = new Map<string, string>()
    const dataTransfer = {
      effectAllowed: "none",
      dropEffect: "none",
      get types() { return [...data.keys()] },
      setData: (type: string, value: string) => { data.set(type, value) },
      getData: (type: string) => data.get(type) ?? "",
      setDragImage: () => {},
    }
    const drag = async (element: Element | null, type: string, clientY?: number): Promise<void> => {
      expect(element).toBeTruthy()
      await act(async () => {
        const event = new Event(type, { bubbles: true, cancelable: true })
        Object.defineProperty(event, "dataTransfer", { value: dataTransfer })
        if (clientY !== undefined) Object.defineProperty(event, "clientY", { value: clientY })
        element?.dispatchEvent(event)
      })
    }
    const handle = (): HTMLButtonElement | null =>
      container.querySelector<HTMLButtonElement>('[data-property-drag-handle="status"]')
    const target = (key: string): HTMLElement | null =>
      container.querySelector<HTMLElement>(`[data-property-row-label="${key}"]`)
    for (const key of ["priority", "type"]) {
      const row = target(key)
      row!.getBoundingClientRect = () => ({ top: 100, height: 32, bottom: 132, left: 0, right: 120, width: 120, x: 0, y: 100, toJSON: () => ({}) }) as DOMRect
    }

    await drag(handle(), "dragstart")
    await drag(target("type"), "dragover", 128)
    expect(target("type")?.getAttribute("data-property-drop-target")).toBe("true")
    expect(target("type")?.getAttribute("data-property-drop-position")).toBe("after")
    await drag(target("type"), "drop", 128)
    expect(fieldKeys().slice(0, 4)).toEqual(["priority", "type", "status", "assignees"])
    await drag(handle(), "dragend")

    await drag(handle(), "dragstart")
    await drag(target("priority"), "dragover", 104)
    expect(target("priority")?.getAttribute("data-property-drop-position")).toBe("before")
    await drag(target("priority"), "drop", 104)
    expect(fieldKeys().slice(0, 4)).toEqual(["status", "priority", "type", "assignees"])
    await drag(handle(), "dragend")
  })

  it("creates a custom select property, edits its value and deletes it", async () => {
    await openIssue()
    await click(trigger("status"))
    expect(menuItem("delete")).toBeNull()
    await click(menuItem("create"))
    const createPanel = (): HTMLElement | null => document.body.querySelector<HTMLElement>('[data-property-cascade="create"]')
    expect(createPanel()).toBeTruthy()
    expect(cascade()?.getAttribute("data-cascade-side")).toBe("right")
    await fill(createPanel()?.querySelector("[data-property-create-name]"), "风险")
    await click(createPanel()?.querySelector('[data-property-create-type="select"]'))
    expect(createPanel()?.querySelector("[data-property-create-options]")).toBeTruthy()
    await nativeClick(createPanel()?.querySelector("[data-property-create-submit]"))
    await flush()
    expect(createPanel()?.querySelector('[role="alert"]')?.textContent).toContain(t("propertyOptionsRequired"))
    await fill(createPanel()?.querySelector("[data-property-create-options]"), "高, 中, 低")
    await nativeClick(createPanel()?.querySelector("[data-property-create-submit]"))
    await flush()
    expect(cascade()).toBeNull()
    expect(trigger("PRP-1")?.textContent).toContain("风险")

    await click(trigger("PRP-1"))
    expect(menuItem("delete")).toBeTruthy()
    await click(menuItem("edit"))
    expect(cascade()?.querySelector<HTMLInputElement>("[data-property-edit-options]")?.value).toContain("高")
    expect(cascade()?.textContent).toContain(t("propertyCustomNote"))
    await press("Escape")
    await press("Escape")
    expect(menu()).toBeNull()

    await click(container.querySelector('button[aria-label="编辑风险"]'))
    await flush()
    const option = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'))
      .find((button) => button.textContent?.trim() === "高")
    await click(option)
    await flush()
    expect(container.querySelector('[data-prop="PRP-1"]')?.textContent).toContain("高")

    await click(trigger("PRP-1"))
    await click(menuItem("delete"))
    const deletePanel = document.body.querySelector<HTMLElement>('[data-property-cascade="delete"]')
    expect(deletePanel?.textContent).toContain(t("propertyDeleteHint", { name: "风险" }))
    await click(deletePanel?.querySelector("[data-property-delete-confirm]"))
    await flush()
    expect(container.querySelector('[data-prop="PRP-1"]')).toBeNull()
    expect(document.body.querySelector('[data-property-cascade="delete"]')).toBeNull()
  })

  it("edits a custom property type and clears stored values", async () => {
    await openIssue()
    await click(trigger("status"))
    await click(menuItem("create"))
    const createPanel = document.body.querySelector<HTMLElement>('[data-property-cascade="create"]')
    await fill(createPanel?.querySelector("[data-property-create-name]"), "金额")
    await click(createPanel?.querySelector('[data-property-create-type="number"]'))
    await nativeClick(createPanel?.querySelector("[data-property-create-submit]"))
    await flush()

    await click(container.querySelector(`button[aria-label="${t("editField", { field: "金额" })}"]`))
    await flush()
    const valueInput = Array.from(document.body.querySelectorAll<HTMLInputElement>("input"))
      .find((entry) => entry.getAttribute("aria-label") === "金额")
    await fill(valueInput, "12")
    const saveValue = Array.from(document.body.querySelectorAll<HTMLButtonElement>("button"))
      .find((entry) => entry.textContent?.trim() === t("save"))
    await nativeClick(saveValue)
    await flush()
    expect(container.querySelector('[data-prop="PRP-1"]')?.textContent).toContain("12")

    await click(trigger("PRP-1"))
    await click(menuItem("edit"))
    const typeTrigger = cascade()?.querySelector<HTMLButtonElement>(`button[aria-label="${t("propertyType")}"]`)
    expect(typeTrigger).toBeTruthy()
    await click(typeTrigger)
    await flush()
    const textType = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'))
      .find((entry) => entry.textContent?.trim() === t("propertyTypeText"))
    await act(async () => { textType?.dispatchEvent(new Event("pointerdown", { bubbles: true })) })
    await click(textType)
    await flush()
    expect(cascade()?.textContent).toContain(t("propertyTypeText"))
    await nativeClick(cascade()?.querySelector("[data-property-update-submit]"))
    await flush()
    expect(menu()).toBeNull()
    expect(container.querySelector('[data-prop="PRP-1"]')?.textContent).not.toContain("12")

    await click(trigger("PRP-1"))
    await click(menuItem("edit"))
    expect(cascade()?.textContent).toContain(t("propertyTypeText"))
  })

  it("creates checkbox, url, person and relation custom properties and edits their values", async () => {
    await openIssue()
    const createPanel = (): HTMLElement | null => document.body.querySelector<HTMLElement>('[data-property-cascade="create"]')
    const createCustom = async (name: string, type: string): Promise<void> => {
      await click(trigger("status"))
      await click(menuItem("create"))
      const panel = createPanel()
      await fill(panel?.querySelector("[data-property-create-name]"), name)
      await click(panel?.querySelector(`[data-property-create-type="${type}"]`))
      expect(panel?.querySelector("[data-property-create-options]")).toBeNull()
      await nativeClick(panel?.querySelector("[data-property-create-submit]"))
      await flush()
    }
    const editInput = async (name: string, value: string): Promise<void> => {
      await click(container.querySelector(`button[aria-label="${t("editField", { field: name })}"]`))
      await flush()
      const input = Array.from(document.body.querySelectorAll<HTMLInputElement>("input"))
        .find((entry) => entry.getAttribute("aria-label") === name)
      await fill(input, value)
      const save = Array.from(document.body.querySelectorAll<HTMLButtonElement>("button"))
        .find((entry) => entry.textContent?.trim() === t("save"))
      await nativeClick(save)
      await flush()
    }
    const pickOption = async (label: string, contains = false): Promise<void> => {
      const item = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'))
        .find((entry) => contains
          ? entry.textContent?.includes(label) === true
          : entry.textContent?.trim() === label)
      await click(item)
      await flush()
    }

    await createCustom("已审核", "checkbox")
    expect(container.querySelector('[data-prop="PRP-1"]')).toBeTruthy()
    await click(container.querySelector(`button[aria-label="${t("editField", { field: "已审核" })}"]`))
    await flush()
    await pickOption(t("propertyYes"))
    expect(container.querySelector('[data-prop="PRP-1"]')?.textContent).toContain(t("propertyYes"))

    await createCustom("链接", "url")
    await editInput("链接", "https://example.com/review")
    const link = container.querySelector<HTMLAnchorElement>('[data-prop="PRP-2"] a')
    expect(link?.getAttribute("href")).toBe("https://example.com/review")
    expect(link?.getAttribute("target")).toBe("_blank")

    await createCustom("协作人", "person")
    await editInput("协作人", "小帮手")
    expect(container.querySelector('[data-prop="PRP-3"]')?.textContent).toContain("小帮手")

    await createCustom("相关工单", "relation")
    await flush()
    await click(container.querySelector(`button[aria-label="${t("editField", { field: "相关工单" })}"]`))
    await flush()
    await pickOption("ISS-18", true)
    expect(container.querySelector('[data-prop="PRP-4"]')?.textContent).toContain("工单看板按状态分栏")
  })

  it("creates a custom multi-select property and saves its option list", async () => {
    await openIssue()
    await click(trigger("status"))
    await click(menuItem("create"))
    const createPanel = (): HTMLElement | null => document.body.querySelector<HTMLElement>('[data-property-cascade="create"]')
    await fill(createPanel()?.querySelector("[data-property-create-name]"), "平台")
    await click(createPanel()?.querySelector('[data-property-create-type="multi"]'))
    await fill(createPanel()?.querySelector("[data-property-create-options]"), "iOS，Android")
    await nativeClick(createPanel()?.querySelector("[data-property-create-submit]"))
    await flush()
    expect(trigger("PRP-1")?.textContent).toContain("平台")

    await click(container.querySelector('button[aria-label="编辑平台"]'))
    await flush()
    const pickOption = async (label: string): Promise<void> => {
      const button = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'))
        .find((entry) => entry.textContent?.trim() === label)
      await click(button)
    }
    await pickOption("iOS")
    await pickOption("Android")
    const save = Array.from(document.body.querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent?.trim() === t("save"))
    await click(save)
    await flush()
    expect(container.querySelector('[data-prop="PRP-1"]')?.textContent).toContain("iOS")
    expect(container.querySelector('[data-prop="PRP-1"]')?.textContent).toContain("Android")
  })
})
