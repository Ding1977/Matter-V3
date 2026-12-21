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

/** jsdom lacks layout geometry ProseMirror reads while handling Enter. */
function installEditorGeometry(): void {
  const rect = (): DOMRect => ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) }) as DOMRect
  Range.prototype.getClientRects = Range.prototype.getClientRects ?? (() => [] as unknown as DOMRectList)
  Range.prototype.getBoundingClientRect = Range.prototype.getBoundingClientRect ?? rect
  HTMLElement.prototype.getClientRects = HTMLElement.prototype.getClientRects ?? (() => [] as unknown as DOMRectList)
  HTMLElement.prototype.getBoundingClientRect = HTMLElement.prototype.getBoundingClientRect ?? rect
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  installDomShims()
  installEditorGeometry()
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

/** Trigger one document edit through the real BlockNote editor shell. */
async function editBlockEditor(scope: ParentNode | null | undefined): Promise<void> {
  const editable = scope?.querySelector<HTMLElement>(".tiptap.ProseMirror")
  expect(editable).toBeTruthy()
  await act(async () => {
    editable?.focus()
    editable?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true, cancelable: true }))
    await new Promise((resolve) => { setTimeout(resolve, 30) })
  })
  await flush()
}

async function render(source: MatterIssueSource): Promise<void> {
  await act(async () => {
    root.render(<MatterCentralPage domain="projects" source={source} sourceKind="sample" t={t} />)
  })
  await flush()
}

describe("project list and detail rail", () => {
  it("opens a project into the rail, shows derived progress, and renders a null ratio as not measurable", async () => {
    await render(createSampleIssueSource())
    expect(container.querySelector('[data-matter-list="projects"] [data-project-id="PRJ-1"]')?.textContent).toContain("44%")
    await click(buttonWith("Matter 客户端 v2"))
    await flush()
    const detail = container.querySelector('[data-matter-project-detail="PRJ-1"]')
    expect(detail).toBeTruthy()
    expect(detail?.textContent).toContain("项目概览")
    expect(detail?.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("44")
    expect(detail?.textContent).toContain("健康度未报告")
    expect(detail?.textContent).toContain("概览正文修订")

    await click(buttonWith("文档与知识库接入"))
    await flush()
    const second = container.querySelector('[data-matter-project-detail="PRJ-2"]')
    expect(second).toBeTruthy()
    expect(second?.textContent).toContain("暂无有效工单可衡量")
    expect(second?.querySelector('[role="progressbar"]')).toBeNull()
    expect(second?.textContent).toContain("概览文档暂不可用")
  })

  it("mounts the overview block editor under its own content revision without touching project metadata", async () => {
    const source = createSampleIssueSource()
    await render(source)
    await click(buttonWith("Matter 客户端 v2"))
    await flush()
    const detail = container.querySelector('[data-matter-project-detail="PRJ-1"]')!
    const editor = detail.querySelector('[data-project-overview-editor]')
    expect(editor?.textContent).toContain("概览正文修订 1")
    expect(editor?.querySelector('[data-matter-body-editor="block"]')).toBeTruthy()
    expect(detail.querySelector('textarea[name="project-overview"]')).toBeNull()
    const before = (await source.listProjects?.({ includeArchived: true }))?.find(entry => entry.id === "PRJ-1")
    expect(before?.rev).toBe(1)
    const beforeDoc = await source.getDocumentForEditor?.("DOC-3")
    expect(beforeDoc?.contentRev).toBe(1)

    await editBlockEditor(editor)
    const saveOverview = buttonWith(t("save"), detail.querySelector('[data-detail-block="overview"]') ?? detail)
    expect(saveOverview?.disabled).toBe(false)
    await click(saveOverview)
    await flush()
    expect(detail.textContent).toContain(t("projectOverviewSaved"))
    const savedDoc = await source.getDocumentForEditor?.("DOC-3")
    expect(savedDoc?.contentRev).toBe(2)
    expect(savedDoc?.blocksJson).not.toBe(beforeDoc?.blocksJson)
    expect((await source.listProjects?.({ includeArchived: true }))?.find(entry => entry.id === "PRJ-1")?.rev).toBe(1)
  })

  it("keeps the overview draft and reports a conflict when content moves externally", async () => {
    const source = createSampleIssueSource()
    await render(source)
    await click(buttonWith("Matter 客户端 v2"))
    await flush()
    const detail = container.querySelector('[data-matter-project-detail="PRJ-1"]')!
    const editor = detail.querySelector('[data-project-overview-editor]')
    await editBlockEditor(editor)
    await source.updateDocumentContent?.({ documentId: "DOC-3", baseContentRev: 1, md: "外部先写入的概览" })
    await click(buttonWith(t("save"), detail.querySelector('[data-detail-block="overview"]') ?? detail))
    await flush()
    expect(detail.textContent).toContain("document/conflict")
    expect(detail.querySelector('[data-project-overview-editor] [data-matter-body-editor="block"]')).toBeTruthy()
    expect((await source.getDocumentForEditor?.("DOC-3"))?.contentRev).toBe(2)
    expect((await source.getDocumentForEditor?.("DOC-3"))?.md).toContain("外部先写入的概览")
    expect(buttonWith(t("save"), detail.querySelector('[data-detail-block="overview"]') ?? detail)?.disabled).toBe(false)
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
    expect(propertyRow(detail, "targetResolution")).toBeTruthy()
    await click(editTrigger(detail, "targetResolution", t("projectResolution")))
    await flush()
    await chooseOption(t("projectResolution_quarter"))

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

  it("derives health and keeps read-only fields as capsules without edit triggers", async () => {
    const source = createSampleIssueSource()
    await render(source)
    await click(buttonWith("Matter 客户端 v2"))
    await flush()
    const detail = container.querySelector('[data-matter-project-detail="PRJ-1"]')!
    expect(propertyRow(detail, "health").textContent).toContain(t("projectView_unreported"))
    expect(editTrigger(detail, "health", t("projectHealth"))).toBeNull()
    expect(propertyRow(detail, "health").querySelector('[data-property-menu-trigger="health"]')).toBeTruthy()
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
    await editBlockEditor(createForm?.querySelector('[data-milestone-editor]'))
    await click(buttonWith("保存里程碑", createForm ?? detail))
    await flush()
    expect(detail.textContent).toContain("已创建里程碑 GA 发布")
    const createdCard = detail.querySelector('[data-milestone-id="MIL-3"]')
    expect(createdCard?.textContent).toContain("GA 发布")
    expect(createdCard?.textContent).toContain("2027-02-15")
    const createdEditor = await source.getMilestoneForEditor?.("MIL-3")
    expect(createdEditor?.contentRev).toBe(1)
    expect(createdEditor?.blocksJson).not.toBe("[]")

    await click(buttonWith("编辑", createdCard))
    await flush()
    const editForm = detail.querySelector('[data-milestone-form="edit"]')
    expect(editForm?.querySelector<HTMLInputElement>('input[name="milestone-title"]')?.value).toBe("GA 发布")
    await editBlockEditor(editForm?.querySelector('[data-milestone-editor]'))
    await setValue(editForm?.querySelector('input[name="milestone-title"]'), "GA 发布 2")
    await setValue(editForm?.querySelector('input[name="milestone-target"]'), "2027-03-01")
    await click(buttonWith("保存里程碑", editForm ?? detail))
    await flush()
    expect(detail.textContent).toContain("已更新里程碑 GA 发布 2")
    expect((await source.listMilestones?.("PRJ-1"))?.find(entry => entry.id === "MIL-3")).toMatchObject({
      title: "GA 发布 2", targetDate: "2027-03-01", rev: 2, contentRev: 2,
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

  it("refreshes milestone revisions after a partial save so the draft can be retried", async () => {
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
    await editBlockEditor(form?.querySelector('[data-milestone-editor]'))

    // Another writer advances the body revision after this editor opened with a draft.
    const current = await source.getMilestoneForEditor?.("MIL-1")
    await source.updateMilestoneContent?.({ milestoneId: "MIL-1", baseContentRev: current?.contentRev ?? 0, md: "外部先写入的正文" })
    await setValue(form?.querySelector('input[name="milestone-title"]'), "Beta 发布 2")
    await click(buttonWith("保存里程碑", form ?? detail))
    await flush()
    expect(detail.textContent).toContain("project-milestone/conflict")
    const retryForm = detail.querySelector('[data-milestone-form="edit"]')
    expect(retryForm).toBeTruthy()
    expect((await source.listMilestones?.("PRJ-1"))?.find(entry => entry.id === "MIL-1")).toMatchObject({ rev: 2, contentRev: 2, md: "外部先写入的正文" })

    await click(buttonWith("保存里程碑", retryForm ?? detail))
    await flush()
    expect(detail.querySelector('[data-milestone-form="edit"]')).toBeNull()
    const finalEditor = await source.getMilestoneForEditor?.("MIL-1")
    expect(finalEditor?.contentRev).toBe(3)
    expect(finalEditor?.md).not.toBe("外部先写入的正文")
    expect(finalEditor?.md).toContain("发布前检查")
    expect(detail.textContent).toContain("已更新里程碑 Beta 发布 2")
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
    await editBlockEditor(form?.querySelector('[data-update-editor]'))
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
    expect((await source.getUpdateForEditor?.("PUP-1"))?.blocksJson).not.toBe("[]")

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
    await editBlockEditor(editForm?.querySelector('[data-update-editor]'))
    await click(buttonWith("保存", editForm ?? detail))
    await flush()
    expect(detail.textContent).toContain("已更新进展更新")
    const editedList = await source.listUpdates?.("PRJ-1")
    expect(editedList?.find(entry => entry.id === "PUP-1")).toMatchObject({
      health: "on-track", rev: 2, contentRev: 2,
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

  it("renders the same detail display controller as issues with its own persisted views", async () => {
    const source = createSampleIssueSource()
    await render(source)
    await click(buttonWith("Matter 客户端 v2"))
    await flush()
    const detail = container.querySelector('[data-matter-project-detail="PRJ-1"]')!
    expect(detail.querySelector('[data-detail-view="default"]')).toBeTruthy()
    expect(detail.querySelector('[role="tablist"][aria-label="详情视图"]')).toBeTruthy()
    expect(Array.from(detail.querySelectorAll("[data-detail-block]")).map(node => node.getAttribute("data-detail-block"))).toEqual([
      "properties", "progress", "milestones", "overview", "updates", "activity", "documents", "evidence",
    ])
    expect(detail.querySelectorAll('[data-ui-template="fields"]')).toHaveLength(1)
    expect(detail.querySelector('[data-ui-template="detail"]')).toBeTruthy()

    // Clone a named project detail view through the shared controller, like an issue detail view.
    await click(detail.querySelector('button[aria-label="新建视图"]'))
    await flush()
    const rename = detail.querySelector('input[aria-label="视图名称"]')
    expect(rename).toBeTruthy()
    await setValue(rename, "交付视图")
    await act(async () => {
      rename?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    })
    await flush()
    expect(Array.from(detail.querySelectorAll('[role="tablist"][aria-label="详情视图"] [role="tab"]')).map(tab => tab.textContent)).toEqual(["默认视图", "交付视图"])

    // The display popover is the shared controller component: hide milestones in the custom view only.
    await click(buttonWith("显示", detail))
    await flush()
    const hideMilestones = document.querySelector<HTMLButtonElement>('[role="dialog"] button[role="switch"][aria-label^="显示 里程碑"]')
    expect(hideMilestones?.getAttribute("aria-checked")).toBe("true")
    await click(hideMilestones)
    await flush()
    expect(detail.querySelector('[data-project-milestones]')).toBeNull()
    expect(detail.querySelector('[data-project-overview-editor]')).toBeTruthy()
    const stored = JSON.parse(window.localStorage.getItem(PROJECT_DETAIL_VIEWS_STORAGE_KEY) ?? "{}") as {
      activeViewId?: string
      views?: Array<{ name?: string; hidden?: string[] }>
    }
    expect(stored.activeViewId).toBe("view")
    expect(stored.views?.[1]).toMatchObject({ name: "交付视图" })
    expect(stored.views?.[1]?.hidden?.some(id => id.startsWith("milestones"))).toBe(true)
    // Issue detail views have a separate store and are never altered by project preferences.
    expect(window.localStorage.getItem(DETAIL_VIEWS_STORAGE_KEY)).toBeNull()

    // Returning to the built-in view restores the milestone block without touching project data.
    await click(Array.from(detail.querySelectorAll('[role="tablist"][aria-label="详情视图"] [role="tab"]'))[0])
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
