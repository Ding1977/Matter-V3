// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createTranslator } from "../src/client/locale.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import type { MatterIssueSource } from "../src/client/contract/index.ts"
import { installDomShims } from "./dom-env.ts"
import { DETAIL_VIEWS_STORAGE_KEY, PROJECT_DETAIL_VIEWS_STORAGE_KEY, readDetailViewsState } from "../src/client/detail/layout.ts"
import { MatterCentralPage } from "../src/client/views/MatterCentralPage.tsx"

const t = createTranslator()
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  installDomShims()
  window.localStorage.clear()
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

async function click(element: Element | null | undefined): Promise<void> {
  expect(element).toBeTruthy()
  await act(async () => {
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  })
}

async function setValue(element: Element | null | undefined, value: string): Promise<void> {
  expect(element).toBeTruthy()
  if (!(element instanceof HTMLInputElement || element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement)) return
  const prototype = element instanceof HTMLTextAreaElement
    ? HTMLTextAreaElement.prototype
    : element instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set
  await act(async () => {
    setter?.call(element, value)
    element.dispatchEvent(new Event("input", { bubbles: true }))
    element.dispatchEvent(new Event("change", { bubbles: true }))
  })
}

function buttonWith(text: string, within: ParentNode | null = container): HTMLButtonElement | undefined {
  return Array.from((within ?? container).querySelectorAll("button"))
    .find((button) => button.textContent?.includes(text) === true || button.getAttribute("aria-label") === text)
}

/** Find a button by exact accessible label. */
function buttonByLabel(label: string, within: ParentNode | null = container): HTMLButtonElement | undefined {
  return Array.from((within ?? container).querySelectorAll("button")).find(button => button.getAttribute("aria-label") === label)
}

/** Find the value-editor trigger inside one property row, excluding the row menu label. */
function editTrigger(detail: ParentNode, key: string, field: string): HTMLButtonElement | null {
  return propertyRow(detail, key).querySelector<HTMLButtonElement>(`button[aria-label="${t("editField", { field })}"]`)
}

/** Find one property row inside the project property fields block. */
function propertyRow(detail: ParentNode, key: string): HTMLElement {
  const row = detail.querySelector<HTMLElement>(`[data-ui-template="fields"] [data-prop="${key}"]`)
  expect(row).toBeTruthy()
  return row!
}

/** Find the input in the currently open property picker popover. */
function menuInput(label: string): HTMLInputElement {
  const input = Array.from(document.body.querySelectorAll<HTMLInputElement>("input")).find(entry => entry.getAttribute("aria-label") === label)
  expect(input).toBeTruthy()
  return input!
}

/** Submit the form that owns a value input. */
async function submitForm(input: HTMLInputElement): Promise<void> {
  await act(async () => {
    input.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
  })
}

/** Pick one option from an open property choice menu. */
async function chooseOption(option: string): Promise<void> {
  const buttons = Array.from(document.body.querySelectorAll("button"))
  const target = buttons.find(button => button.textContent?.trim() === option)
    ?? buttons.find(button => button.getAttribute("aria-label") === option)
  await click(target)
  await flush()
}

/** Edit one text-typed property capsule through its picker input. */
async function editTextProperty(detail: ParentNode, key: string, label: string, value: string): Promise<void> {
  await click(propertyRow(detail, key).querySelector(`button[aria-label="${t("editField", { field: label })}"]`))
  await flush()
  const input = menuInput(label)
  await setValue(input, value)
  await submitForm(input)
  await flush()
}

async function render(source: MatterIssueSource): Promise<void> {
  await act(async () => {
    root.render(<MatterCentralPage domain="projects" source={source} sourceKind="sample" t={t} />)
  })
  await flush()
}

describe("project list and detail rail", () => {
  it("opens a project into the detail page, shows health as a page block, and omits the retired progress block", async () => {
    await render(createSampleIssueSource())
    expect(container.querySelector('[data-matter-list="projects"] [data-project-id="PRJ-1"]')?.textContent).toContain("44%")
    await click(buttonWith("Matter 客户端 v2"))
    await flush()
    const detail = container.querySelector('[data-matter-project-detail="PRJ-1"]')
    expect(detail).toBeTruthy()
    expect(detail?.querySelector('[data-project-overview-editor]')).toBeTruthy()
    expect(detail?.querySelector('[data-project-health-block]')?.textContent).toContain(t("projectView_unreported"))
    expect(detail?.querySelector('[data-project-progress-block]')).toBeNull()
    expect(detail?.querySelector('[data-project-health-block]')).toBeTruthy()

    await click(buttonWith("文档与知识库接入"))
    await flush()
    const second = container.querySelector('[data-matter-project-detail="PRJ-2"]')
    expect(second).toBeTruthy()
    expect(second?.textContent).toContain("概览文档暂不可用")
    expect(second?.querySelector('[data-project-progress-block]')).toBeNull()
    expect(second?.querySelector('[role="progressbar"]')).toBeNull()
  })

  it("mounts the overview body editor like the work-item description without metadata writes", async () => {
    const source = createSampleIssueSource()
    await render(source)
    await click(buttonWith("Matter 客户端 v2"))
    await flush()
    const detail = container.querySelector('[data-matter-project-detail="PRJ-1"]')!
    const editor = detail.querySelector('[data-project-overview-editor]')
    expect(editor).toBeTruthy()
    expect(editor?.querySelector('[data-matter-body-editor="block"]')).toBeTruthy()
    expect(detail.querySelector('[data-detail-block="overview"] [data-detail-block-head="overview"]')).toBeNull()
    expect(detail.textContent).not.toContain(t("projectOverviewRevHint").replace("{rev}", "1"))
    expect(detail.querySelector('textarea[name="project-overview"]')).toBeNull()
    const before = (await source.listProjects?.({ includeArchived: true }))?.find(entry => entry.id === "PRJ-1")
    expect(before?.rev).toBe(1)
    expect((await source.getDocumentForEditor?.("DOC-3"))?.contentRev).toBe(1)
  })

  it("edits header identity controls and project settings under the current revision", async () => {
    const source = createSampleIssueSource()
    await render(source)
    await click(buttonWith("Matter 客户端 v2"))
    await flush()
    const detail = container.querySelector('[data-matter-project-detail="PRJ-1"]')!

    // Icon picker: shared DSH/Lucide icon catalog with a palette color footer.
    await click(buttonByLabel(t("editField", { field: t("projectIcon") }), detail))
    await flush()
    const picker = document.querySelector<HTMLElement>('[data-project-icon-picker]')
    expect(picker).toBeTruthy()
    const targetOption = picker?.querySelector<HTMLButtonElement>('[data-icon-option="lucide:Target"]')
    expect(targetOption).toBeTruthy()
    await click(targetOption)
    await flush()
    expect(picker?.querySelector('[data-icon-option="lucide:Target"]')?.getAttribute("aria-pressed")).toBe("true")
    await click(buttonByLabel(t("labelColor_green"), picker))
    await flush()
    expect(detail.querySelector('[data-project-header-icon="lucide:Target"]')).toBeTruthy()
    expect(detail.querySelector('[data-project-header-color="green"]')).toBeTruthy()
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    })
    await flush()

    // Summary edits inline from the header instead of the property block.
    const summaryButton = detail.querySelector<HTMLButtonElement>('[data-project-header-summary]')
    await click(summaryButton)
    await flush()
    const summaryInput = detail.querySelector<HTMLInputElement>('input[aria-label="摘要"]')
    await setValue(summaryInput, "新的项目摘要")
    await act(async () => {
      summaryInput?.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
    })
    await flush()
    expect(detail.querySelector('[data-project-header-summary]')?.textContent).toContain("新的项目摘要")

    // Update cadence lives under the top-bar more menu (project settings submenu).
    expect(detail.querySelector(`button[aria-label="${t("projectSettings")}"]`)).toBeNull()
    await click(buttonByLabel(t("detailMoreActions"), container))
    await flush()
    const settingsItem = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
      .find(button => button.textContent?.trim() === t("projectSettings"))
    expect(settingsItem).toBeTruthy()
    await click(settingsItem)
    await flush()
    const weeklyItem = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
      .find(button => button.textContent?.trim() === t("projectCadence_weekly"))
    expect(weeklyItem).toBeTruthy()
    await click(weeklyItem)
    await flush()
    const saved = (await source.listProjects?.({ includeArchived: true }))?.find(entry => entry.id === "PRJ-1")
    expect(saved).toMatchObject({ icon: "lucide:Target", color: "green", summary: "新的项目摘要", updateCadence: "weekly" })
  })

  it("edits the title inline and properties through shared capsule pickers under baseRev, refreshing the list", async () => {
    const source = createSampleIssueSource()
    await render(source)
    await click(buttonWith("Matter 客户端 v2"))
    await flush()
    const detail = container.querySelector('[data-matter-project-detail="PRJ-1"]')!
    // Exactly one property surface, built from the same DetailFields + shared property picker language as issues.
    expect(detail.querySelectorAll('[data-ui-template="fields"]')).toHaveLength(1)
    expect(detail.querySelector('[data-detail-block="properties"] [data-ui-template="fields"]')).toBeTruthy()
    expect(detail.querySelector('[data-detail-block="attributes"]')).toBeNull()

    // Inline title uses the shared IssueTitle control (native input) instead of a form field.
    await click(buttonByLabel(t("editField", { field: t("field_title") }), detail))
    await flush()
    const titleInput = menuInput(t("field_title"))
    await setValue(titleInput, "Matter 交付工作台")
    await submitForm(titleInput)
    await flush()
    expect(detail.textContent).toContain(t("projectUpdated"))
    expect((await source.listProjects?.({ includeArchived: true }))?.find(entry => entry.id === "PRJ-1")?.title).toBe("Matter 交付工作台")
    expect(container.querySelector('[data-matter-list="projects"] [data-project-id="PRJ-1"]')?.textContent).toContain("Matter 交付工作台")

    // Status and priority use the shared choice-menu value pickers.
    await click(editTrigger(detail, "status", t("field_status")))
    await flush()
    await chooseOption(t("projectStatus_completed"))
    expect(propertyRow(detail, "status").textContent).toContain(t("projectStatus_completed"))
    await click(editTrigger(detail, "priority", t("field_priority")))
    await flush()
    await chooseOption(t("priority_p0"))
    expect(propertyRow(detail, "priority").textContent).toContain(t("priority_p0"))

    // Labels are picked through the shared LabelsPicker and save immediately.
    await click(editTrigger(detail, "labels", t("field_labels")))
    await flush()
    await click(Array.from(document.body.querySelectorAll<HTMLButtonElement>("button"))
      .find(button => button.textContent?.trim() === "模板"))
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    })
    await flush()
    await editTextProperty(detail, "members", t("projectMembers"), "小帮手")

    // Date capsules open the shared calendar panel; changing granularity uses a choice-menu option.
    await click(editTrigger(detail, "target", t("projectEnd")))
    await flush()
    expect(document.body.querySelector('[role="dialog"]')).toBeTruthy()
    expect(buttonByLabel("2027-01-15", document.body)?.getAttribute("data-selected")).toBe("true")
    for (let step = 0; step < 5; step += 1) {
      await click(buttonByLabel(t("calendarNext"), document.body))
    }
    await click(buttonByLabel("2027-06-30", document.body))
    await flush()
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
    // Granularity lives inside the date calendar instead of separate property rows.
    expect(detail.querySelector('[data-prop="startResolution"]')).toBeNull()
    expect(detail.querySelector('[data-prop="targetResolution"]')).toBeNull()
    await click(editTrigger(detail, "target", t("projectEnd")))
    await flush()
    expect(document.body.querySelector('[data-resolution-option="day"]')?.getAttribute("aria-pressed")).toBe("true")
    await click(document.body.querySelector('[data-resolution-option="quarter"]'))
    await flush()
    expect(document.body.querySelector('[data-resolution-option="quarter"]')?.getAttribute("aria-pressed")).toBe("true")
    expect(propertyRow(detail, "target").textContent).toContain("2027 年 Q2")
    expect(container.querySelector('[data-matter-list="projects"] [data-project-id="PRJ-1"]')?.textContent).toContain("2027 年 Q2")
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    })
    await flush()

    // Changing the lead adds it to the roster through the roster port under the updated revision.
    await editTextProperty(detail, "lead", t("projectLead"), "新负责人")

    expect(detail.textContent).toContain(t("projectUpdated"))
    const saved = (await source.listProjects?.({ includeArchived: true }))?.find(entry => entry.id === "PRJ-1")
    expect(saved).toMatchObject({
      title: "Matter 交付工作台",
      status: "completed",
      priority: "p0",
      labels: ["客户端", "模板"],
      leadId: "新负责人",
      // Roster edits keep the old lead in the set; a new lead is added automatically.
      memberIds: ["小帮手", "我", "新负责人"],
      targetDate: "2027-06-30",
      targetResolution: "quarter",
    })
    expect(saved?.rev).toBe(10)
    expect(saved?.completedAt).toBeTypeOf("number")
    expect(container.querySelector('[data-matter-list="projects"] [data-project-id="PRJ-1"]')?.textContent).toContain("已完成")
    expect(propertyRow(detail, "members").textContent).toContain("小帮手")
  })

  it("keeps plan-date granularity in the calendar and shows dates at their granularity", async () => {
    const source = createSampleIssueSource()
    await render(source)
    await click(buttonWith("Matter 客户端 v2"))
    await flush()
    const detail = container.querySelector('[data-matter-project-detail="PRJ-1"]')!
    expect(propertyRow(detail, "start").textContent).toContain("2026-12-01")
    expect(propertyRow(detail, "target").textContent).toContain("2027-01-15")

    await click(editTrigger(detail, "start", t("projectStart")))
    await flush()
    const startDialog = document.body.querySelector('[role="dialog"]')!
    expect(startDialog.querySelectorAll("[data-resolution-option]")).toHaveLength(5)
    expect(startDialog.querySelector('[data-resolution-option="day"]')?.getAttribute("aria-pressed")).toBe("true")
    await click(startDialog.querySelector('[data-resolution-option="month"]'))
    await flush()
    expect(propertyRow(detail, "start").textContent).toContain("2026 年 12 月")
    expect((await source.listProjects?.({ includeArchived: true }))?.find(entry => entry.id === "PRJ-1"))
      .toMatchObject({ startResolution: "month" })
    // Saving granularity keeps the calendar open so a date can still be chosen.
    expect(document.body.querySelector('[role="dialog"]')).toBeTruthy()
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    })
    await flush()
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()

    // A date picked after choosing granularity saves both together.
    await click(editTrigger(detail, "target", t("projectEnd")))
    await flush()
    const targetDialog = document.body.querySelector('[role="dialog"]')!
    await click(targetDialog.querySelector('[data-resolution-option="month"]'))
    await flush()
    const reopened = document.body.querySelector('[role="dialog"]')!
    await click(reopened.querySelector('[data-date="2027-01-20"]'))
    await flush()
    expect((await source.listProjects?.({ includeArchived: true }))?.find(entry => entry.id === "PRJ-1"))
      .toMatchObject({ targetDate: "2027-01-20", targetResolution: "month" })
    expect(propertyRow(detail, "target").textContent).toContain("2027 年 1 月")
  })

  it("manages project property visibility and cascade info in the project view store", async () => {
    const source = createSampleIssueSource()
    await render(source)
    await click(buttonWith("Matter 客户端 v2"))
    await flush()
    const detail = container.querySelector('[data-matter-project-detail="PRJ-1"]')!
    await click(detail.querySelector('[data-property-menu-trigger="status"]'))
    await click(document.body.querySelector('[data-property-item="edit"]'))
    expect(document.body.querySelector('[data-property-cascade="edit"] [data-property-option="active"]')).toBeTruthy()
    await click(document.body.querySelector('[data-property-item="visibility"]'))
    await click(document.body.querySelector<HTMLButtonElement>(
      `button[role="switch"][aria-label="${t("propertyVisibilitySwitch", { field: t("field_labels") })}"]`,
    ))
    await flush()
    expect(detail.querySelector('[data-prop="labels"]')).toBeNull()
    expect(readDetailViewsState(undefined, PROJECT_DETAIL_VIEWS_STORAGE_KEY).views[0]?.properties?.hidden).toEqual(["labels"])
  })

  it("shows health as a page block and keeps identity fields out of the properties block", async () => {
    const source = createSampleIssueSource()
    await render(source)
    await click(buttonWith("Matter 客户端 v2"))
    await flush()
    const detail = container.querySelector('[data-matter-project-detail="PRJ-1"]')!
    const health = detail.querySelector('[data-project-health-block]')
    expect(health?.querySelector('[data-project-health-value="unreported"]')).toBeTruthy()
    expect(health?.textContent).toContain(t("projectView_unreported"))
    expect(detail.querySelector('[data-ui-template="fields"] [data-prop="health"]')).toBeNull()
    for (const key of ["summary", "icon", "color", "updateCadence"]) {
      expect(detail.querySelector(`[data-ui-template="fields"] [data-prop="${key}"]`)).toBeNull()
    }
    // Header identity controls stay editable instead of living as property rows.
    expect(detail.querySelector('[data-project-header-icon="🚀"]')).toBeTruthy()
    expect(detail.querySelector('[data-project-header-color="blue"]')).toBeTruthy()
    expect(detail.querySelector('[data-project-header-summary]')).toBeTruthy()
  })

  it("archives without changing workflow status, renders read-only properties, and restores", async () => {
    const source = createSampleIssueSource()
    await render(source)
    await click(buttonWith("Matter 客户端 v2"))
    await flush()
    const detail = container.querySelector('[data-matter-project-detail="PRJ-1"]')!
    expect(editTrigger(detail, "status", t("field_status"))).toBeTruthy()
    await click(buttonByLabel(t("detailMoreActions"), container))
    await flush()
    await click(Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
      .find(button => button.textContent?.trim() === t("projectArchive")))
    await flush()
    const archivedDetail = container.querySelector('[data-matter-project-detail="PRJ-1"]')!
    expect(archivedDetail.getAttribute("data-archived")).toBe("true")
    expect(archivedDetail.textContent).toContain(t("projectArchivedNotice"))
    const fields = archivedDetail.querySelector('[data-detail-block="properties"] [data-ui-template="fields"]')
    expect(fields).toBeTruthy()
    const editPrefix = t("editField", { field: "" }).trim()
    const editTriggers = Array.from(fields?.querySelectorAll("button") ?? [])
      .filter((button) => button.getAttribute("aria-label")?.startsWith(editPrefix) === true)
    expect(editTriggers).toHaveLength(0)
    expect(propertyRow(archivedDetail, "status").querySelector('[data-property-menu-trigger="status"]')).toBeTruthy()
    expect(buttonByLabel(t("editField", { field: t("field_title") }), archivedDetail)).toBeUndefined()
    expect(archivedDetail.querySelector('[data-project-overview-editor] [contenteditable="true"]')).toBeNull()
    const archived = (await source.listProjects?.({ includeArchived: true }))?.find(entry => entry.id === "PRJ-1")
    expect(archived).toMatchObject({ status: "active" })
    expect(archived?.archivedAt).toBeTypeOf("number")
    expect(container.querySelector('[data-matter-list="projects"] [data-project-id="PRJ-1"]')).toBeNull()

    await click(buttonByLabel(t("detailMoreActions"), container))
    await flush()
    await click(Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
      .find(button => button.textContent?.trim() === t("projectUnarchive")))
    await flush()
    const restoredDetail = container.querySelector('[data-matter-project-detail="PRJ-1"]')!
    expect(restoredDetail.getAttribute("data-archived")).toBe("false")
    const restored = (await source.listProjects?.({ includeArchived: true }))?.find(entry => entry.id === "PRJ-1")
    expect(restored?.archivedAt).toBeUndefined()
    expect(restored?.status).toBe("active")
    expect(buttonByLabel(t("editField", { field: t("field_status") }), restoredDetail)).toBeTruthy()
    expect(buttonByLabel(t("editField", { field: t("field_title") }), restoredDetail)).toBeTruthy()
  })

  it("creates, edits, reorders and deletes milestones inside the project rail with derived progress", async () => {
    const source = createSampleIssueSource()
    await render(source)
    await click(buttonWith("Matter 客户端 v2"))
    await flush()
    const detail = container.querySelector('[data-matter-project-detail="PRJ-1"]')!
    expect(detail.querySelectorAll("[data-milestone-id]")).toHaveLength(2)
    const first = detail.querySelector('[data-milestone-id="MIL-1"]')
    expect(first?.textContent).toContain("Beta 发布")
    expect(first?.textContent).toContain("2027-01-15")
    expect(first?.querySelector('[data-milestone-progress]')?.textContent).toMatch(/\d+% · \d+\/\d+/)
    expect(detail.querySelector('[data-milestone-id="MIL-2"]')?.getAttribute("data-milestone-state")).toBe("done")

    await click(buttonWith("新增里程碑", detail))
    await flush()
    const createForm = detail.querySelector('[data-milestone-form="create"]')
    expect(createForm).toBeTruthy()
    await setValue(createForm?.querySelector('input[name="milestone-title"]'), "GA 发布")
    await setValue(createForm?.querySelector('input[name="milestone-target"]'), "2027-02-15")
    expect(createForm?.querySelector('[data-matter-body-editor="block"]')).toBeTruthy()
    expect(createForm?.querySelector('textarea[name="milestone-md"]')).toBeNull()
    await click(buttonWith("保存里程碑", createForm ?? detail))
    await flush()
    expect(detail.textContent).toContain("已创建里程碑 GA 发布")
    const createdCard = detail.querySelector('[data-milestone-id="MIL-3"]')
    expect(createdCard?.textContent).toContain("GA 发布")
    expect(createdCard?.textContent).toContain("2027-02-15")
    expect((await source.getMilestoneForEditor?.("MIL-3"))?.contentRev).toBe(1)

    await click(buttonWith("编辑", createdCard))
    await flush()
    const editForm = detail.querySelector('[data-milestone-form="edit"]')
    expect(editForm?.querySelector<HTMLInputElement>('input[name="milestone-title"]')?.value).toBe("GA 发布")
    await setValue(editForm?.querySelector('input[name="milestone-title"]'), "GA 发布 2")
    await setValue(editForm?.querySelector('input[name="milestone-target"]'), "2027-03-01")
    await click(buttonWith("保存里程碑", editForm ?? detail))
    await flush()
    expect(detail.textContent).toContain("已更新里程碑 GA 发布 2")
    expect((await source.listMilestones?.("PRJ-1"))?.find(entry => entry.id === "MIL-3")).toMatchObject({
      title: "GA 发布 2", targetDate: "2027-03-01", rev: 2, contentRev: 1,
    })

    await click(buttonWith("上移", detail.querySelector('[data-milestone-id="MIL-3"]')))
    await flush()
    const order = Array.from(detail.querySelectorAll("[data-milestone-id]")).map(card => card.getAttribute("data-milestone-id"))
    expect(order).toEqual(["MIL-1", "MIL-3", "MIL-2"])
    expect((await source.listMilestones?.("PRJ-1"))?.map(entry => entry.id)).toEqual(["MIL-1", "MIL-3", "MIL-2"])

    await click(buttonWith("删除", detail.querySelector('[data-milestone-id="MIL-3"]')))
    await flush()
    expect(detail.textContent).toContain("已删除里程碑 GA 发布 2")
    expect(detail.querySelector('[data-milestone-id="MIL-3"]')).toBeNull()
    expect((await source.listMilestones?.("PRJ-1"))?.map(entry => entry.id)).toEqual(["MIL-1", "MIL-2"])
  })

  it("keeps an external milestone body change while saving metadata after the editor loaded", async () => {
    const source = createSampleIssueSource()
    await render(source)
    await click(buttonWith("Matter 客户端 v2"))
    await flush()
    const detail = container.querySelector('[data-matter-project-detail="PRJ-1"]')!
    const card = detail.querySelector('[data-milestone-id="MIL-1"]')
    await click(buttonWith("编辑", card))
    await flush()
    const form = detail.querySelector('[data-milestone-form="edit"]')
    expect(form).toBeTruthy()

    // Another writer advances the body revision while this editor holds unchanged blocks.
    const current = await source.getMilestoneForEditor?.("MIL-1")
    await source.updateMilestoneContent?.({ milestoneId: "MIL-1", baseContentRev: current?.contentRev ?? 0, md: "外部先写入的正文" })
    await setValue(form?.querySelector('input[name="milestone-title"]'), "Beta 发布 2")
    await click(buttonWith("保存里程碑", form ?? detail))
    await flush()
    expect(detail.querySelector('[data-milestone-form="edit"]')).toBeNull()
    expect((await source.listMilestones?.("PRJ-1"))?.find(entry => entry.id === "MIL-1")).toMatchObject({ rev: 2, contentRev: 2, md: "外部先写入的正文", title: "Beta 发布 2" })
  })

  it("keeps milestone editing read-only on an archived project", async () => {
    const source = createSampleIssueSource()
    await render(source)
    await click(buttonWith("Matter 客户端 v2"))
    await flush()
    const detail = container.querySelector('[data-matter-project-detail="PRJ-1"]')!
    await click(buttonByLabel(t("detailMoreActions"), container))
    await flush()
    await click(Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
      .find(button => button.textContent?.trim() === t("projectArchive")))
    await flush()
    const archivedDetail = container.querySelector('[data-matter-project-detail="PRJ-1"]')!
    expect(buttonWith("新增里程碑", archivedDetail)).toBeUndefined()
    const card = archivedDetail.querySelector('[data-milestone-id="MIL-1"]')
    expect(buttonWith("编辑", card ?? archivedDetail)).toBeUndefined()
    expect(buttonWith("删除", card ?? archivedDetail)).toBeUndefined()
    expect(buttonWith("上移", card ?? archivedDetail)).toBeUndefined()
  })

  it("publishes update snapshots, derives project health from latest, edits without rewriting snapshot, and falls back on delete", async () => {
    const source = createSampleIssueSource()
    await render(source)
    await click(buttonWith("Matter 客户端 v2"))
    await flush()
    const detail = container.querySelector('[data-matter-project-detail="PRJ-1"]')!
    expect(detail.textContent).toContain("健康度未报告")
    expect(detail.textContent).toContain("还没有进展更新")

    await click(buttonWith("写进展", detail))
    await flush()
    const form = detail.querySelector('[data-update-form="create"]')
    expect(form).toBeTruthy()
    await setValue(form?.querySelector('select[name="update-health"]'), "at-risk")
    expect(form?.querySelector('[data-matter-body-editor="block"]')).toBeTruthy()
    expect(form?.querySelector('textarea[name="update-md"]')).toBeNull()
    await click(buttonWith("发布更新", form ?? detail))
    await flush()
    expect(detail.textContent).toContain("已发布进展更新")
    const firstCard = detail.querySelector('[data-update-id="PUP-1"]')
    expect(firstCard?.textContent).toContain("有风险")
    expect(firstCard?.querySelector('[data-update-snapshot]')?.textContent).toContain("44% · 4/9")
    expect(detail.textContent).not.toContain("健康度未报告")
    expect(detail.textContent).toContain("有风险")
    expect(container.querySelector('[data-matter-list="projects"] [data-project-health="at-risk"]')?.textContent).toContain("有风险")
    const firstList = await source.listUpdates?.("PRJ-1")
    const firstSnapshot = JSON.stringify(firstList?.[0]?.snapshot)
    expect(firstList?.[0]).toMatchObject({ id: "PUP-1", health: "at-risk", rev: 1, contentRev: 1 })

    // Change work items after publication: current progress moves, historical snapshot does not.
    await source.setStatus?.({ issueId: "ISS-4", baseRev: 1, status: "canceled" })
    await flush()
    expect(JSON.stringify((await source.listUpdates?.("PRJ-1"))?.[0]?.snapshot)).toBe(firstSnapshot)

    await click(buttonWith("写进展", detail))
    await flush()
    const secondForm = detail.querySelector('[data-update-form="create"]')
    await setValue(secondForm?.querySelector('select[name="update-health"]'), "off-track")
    await click(buttonWith("发布更新", secondForm ?? detail))
    await flush()
    expect(Array.from(detail.querySelectorAll("[data-update-id]")).map(card => card.getAttribute("data-update-id"))).toEqual(["PUP-2", "PUP-1"])
    expect(detail.textContent).toContain("偏离轨道")

    const olderCard = detail.querySelector('[data-update-id="PUP-1"]')
    await click(buttonWith("编辑", olderCard))
    await flush()
    const editForm = detail.querySelector('[data-update-form="edit"]')
    await setValue(editForm?.querySelector('select[name="update-health"]'), "on-track")
    await click(buttonWith("保存", editForm ?? detail))
    await flush()
    expect(detail.textContent).toContain("已更新进展更新")
    const editedList = await source.listUpdates?.("PRJ-1")
    expect(editedList?.find(entry => entry.id === "PUP-1")).toMatchObject({
      health: "on-track", md: "", rev: 2, contentRev: 1,
    })
    expect(JSON.stringify(editedList?.find(entry => entry.id === "PUP-1")?.snapshot)).toBe(firstSnapshot)
    // Editing an older report does not replace the newer latest health.
    expect(detail.textContent).toContain("偏离轨道")

    await click(buttonWith("删除", detail.querySelector('[data-update-id="PUP-2"]')))
    await flush()
    expect(detail.textContent).toContain("已删除进展更新")
    expect((await source.listUpdates?.("PRJ-1"))?.map(entry => entry.id)).toEqual(["PUP-1"])
    expect(detail.querySelector('[data-update-id="PUP-2"]')).toBeNull()
    expect(detail.textContent).toContain("正常推进")
    expect(detail.textContent).not.toContain("偏离轨道")
  })

  it("integrates the project page tabs into the detail view bar and keeps the display popover", async () => {
    const source = createSampleIssueSource()
    await render(source)
    await click(buttonWith("Matter 客户端 v2"))
    await flush()
    const detail = container.querySelector('[data-matter-project-detail="PRJ-1"]')!
    expect(detail.querySelector('[data-detail-view="default"]')).toBeTruthy()
    // Page tabs replace the block-view tabs in the controller view bar; there is no duplicate tab row.
    const pageTablist = detail.querySelector('[role="tablist"][aria-label="项目页面"]')
    expect(pageTablist).toBeTruthy()
    expect(detail.querySelectorAll('[data-project-page-tab="overview"]')).toHaveLength(1)
    expect(detail.querySelector('[role="tablist"][aria-label="详情视图"]')).toBeNull()
    expect(detail.querySelector('button[aria-label="新建视图"]')).toBeNull()
    expect(Array.from(detail.querySelectorAll("[data-detail-block]")).map(node => node.getAttribute("data-detail-block"))).toEqual([
      "properties", "health", "milestones", "overview", "updates", "activity", "documents", "links",
    ])
    expect(detail.querySelector('[data-project-links]')).toBeTruthy()
    expect(detail.querySelector('input[name="project-link-url"]')).toBeNull()
    expect(detail.querySelectorAll('[data-ui-template="fields"]')).toHaveLength(1)
    expect(detail.querySelector('[data-ui-template="detail"]')).toBeTruthy()
    expect(detail.querySelector('[data-project-evidence]')).toBeNull()

    // The display popover still hides blocks in the built-in view and persists to the project view store.
    await click(buttonWith("显示", detail))
    await flush()
    const hideMilestones = document.querySelector<HTMLButtonElement>('[role="dialog"] button[role="switch"][aria-label^="显示 里程碑"]')
    expect(hideMilestones?.getAttribute("aria-checked")).toBe("true")
    await click(hideMilestones)
    await flush()
    expect(detail.querySelector('[data-project-milestones]')).toBeNull()
    expect(detail.querySelector('[data-project-overview-editor]')).toBeTruthy()
    const stored = readDetailViewsState(undefined, PROJECT_DETAIL_VIEWS_STORAGE_KEY)
    expect(stored.views[0]?.hidden?.some(id => id.startsWith("milestones"))).toBe(true)
    // Issue detail views have a separate store and are never altered by project preferences.
    expect(window.localStorage.getItem(DETAIL_VIEWS_STORAGE_KEY)).toBeNull()

    // Toggling the block back restores the milestone block without touching project data.
    const showMilestones = document.querySelector<HTMLButtonElement>('[role="dialog"] button[role="switch"][aria-label^="显示 里程碑"]')
    await click(showMilestones)
    await flush()
    expect(detail.querySelector('[data-project-milestones]')).toBeTruthy()
    expect((await source.listMilestones?.("PRJ-1"))?.map(entry => entry.id)).toEqual(["MIL-1", "MIL-2"])
  })

  it("keeps updates read-only when archived", async () => {
    const source = createSampleIssueSource()
    await render(source)
    await click(buttonWith("Matter 客户端 v2"))
    await flush()
    const detail = container.querySelector('[data-matter-project-detail="PRJ-1"]')!
    await click(buttonByLabel(t("detailMoreActions"), container))
    await flush()
    await click(Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
      .find(button => button.textContent?.trim() === t("projectArchive")))
    await flush()
    const archivedDetail = container.querySelector('[data-matter-project-detail="PRJ-1"]')!
    expect(buttonWith("写进展", archivedDetail)).toBeUndefined()
    expect(archivedDetail.querySelector("[data-update-id]")).toBeNull()
  })
})
