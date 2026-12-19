// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createTranslator } from "../src/client/locale.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import type { MatterIssueSource } from "../src/client/contract/index.ts"
import { installDomShims } from "./dom-env.ts"
import { DETAIL_VIEWS_STORAGE_KEY, PROJECT_DETAIL_VIEWS_STORAGE_KEY } from "../src/client/detail/layout.ts"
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

  it("saves the overview document through its content revision without touching project metadata revision", async () => {
    const source = createSampleIssueSource()
    await render(source)
    await click(buttonWith("Matter 客户端 v2"))
    await flush()
    const detail = container.querySelector('[data-matter-project-detail="PRJ-1"]')!
    const editor = detail.querySelector('[data-project-overview-editor]')
    expect(editor?.textContent).toContain("概览正文修订 1")
    const before = (await source.listProjects?.({ includeArchived: true }))?.find(entry => entry.id === "PRJ-1")
    expect(before?.rev).toBe(1)

    await setValue(detail.querySelector<HTMLTextAreaElement>('textarea[name="project-overview"]'), "## 结果\n\n交付可验证的项目概览")
    await flush()
    const saveOverview = buttonWith("保存", editor ?? detail)
    await click(saveOverview)
    await flush()
    expect(detail.textContent).toContain("已保存项目概览")
    expect(detail.textContent).toContain("概览正文修订 2")
    const updatedDoc = await source.getDocumentForEditor?.("DOC-3")
    expect(updatedDoc?.md).toContain("交付可验证的项目概览")
    expect(updatedDoc?.contentRev).toBe(2)
    const after = (await source.listProjects?.({ includeArchived: true }))?.find(entry => entry.id === "PRJ-1")
    expect(after?.rev).toBe(1)
  })

  it("saves metadata, roster and labels under baseRev and refreshes the list through onChanged", async () => {
    const source = createSampleIssueSource()
    await render(source)
    await click(buttonWith("Matter 客户端 v2"))
    await flush()
    const detail = container.querySelector('[data-matter-project-detail="PRJ-1"]')!
    await setValue(detail.querySelector<HTMLInputElement>('input[name="project-detail-title"]'), "Matter 交付工作台")
    await setValue(detail.querySelector<HTMLSelectElement>('select[name="project-detail-status"]'), "completed")
    await setValue(detail.querySelector<HTMLSelectElement>('select[name="project-detail-priority"]'), "p0")
    await setValue(detail.querySelector<HTMLInputElement>('input[name="project-detail-labels"]'), "平台, 增长, 平台")
    await setValue(detail.querySelector<HTMLInputElement>('input[name="project-detail-members"]'), "我, 小帮手")
    await setValue(detail.querySelector<HTMLInputElement>('input[name="project-detail-target"]'), "2027-06-30")
    await setValue(detail.querySelector<HTMLSelectElement>('select[name="project-detail-target-resolution"]'), "quarter")
    await flush()
    await click(buttonWith("保存属性", detail))
    await flush()
    expect(detail.textContent).toContain("已保存项目属性")
    const saved = (await source.listProjects?.({ includeArchived: true }))?.find(entry => entry.id === "PRJ-1")
    expect(saved).toMatchObject({
      title: "Matter 交付工作台",
      status: "completed",
      priority: "p0",
      labels: ["平台", "增长"],
      memberIds: ["我", "小帮手"],
      targetDate: "2027-06-30",
      targetResolution: "quarter",
    })
    expect(saved?.rev).toBe(3)
    expect(saved?.completedAt).toBeTypeOf("number")
    expect(container.querySelector('[data-matter-list="projects"] [data-project-id="PRJ-1"]')?.textContent).toContain("Matter 交付工作台")
    expect(container.querySelector('[data-matter-list="projects"] [data-project-id="PRJ-1"]')?.textContent).toContain("已完成")
  })

  it("archives without changing workflow status, makes fields read-only, and restores", async () => {
    const source = createSampleIssueSource()
    await render(source)
    await click(buttonWith("Matter 客户端 v2"))
    await flush()
    const detail = container.querySelector('[data-matter-project-detail="PRJ-1"]')!
    await click(buttonWith("归档项目", detail))
    await flush()
    expect(detail.getAttribute("data-archived")).toBe("true")
    expect(detail.textContent).toContain("项目已归档，属性与概览只读")
    expect(detail.querySelector<HTMLInputElement>('input[name="project-detail-title"]')?.disabled).toBe(true)
    expect(detail.querySelector<HTMLTextAreaElement>('textarea[name="project-overview"]')?.disabled).toBe(true)
    const archived = (await source.listProjects?.({ includeArchived: true }))?.find(entry => entry.id === "PRJ-1")
    expect(archived).toMatchObject({ status: "active" })
    expect(archived?.archivedAt).toBeTypeOf("number")
    expect(container.querySelector('[data-matter-list="projects"] [data-project-id="PRJ-1"]')).toBeNull()

    await click(buttonWith("恢复项目", detail))
    await flush()
    expect(detail.getAttribute("data-archived")).toBe("false")
    const restored = (await source.listProjects?.({ includeArchived: true }))?.find(entry => entry.id === "PRJ-1")
    expect(restored?.archivedAt).toBeUndefined()
    expect(restored?.status).toBe("active")
    expect(detail.querySelector<HTMLInputElement>('input[name="project-detail-title"]')?.disabled).toBe(false)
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
    await setValue(createForm?.querySelector('textarea[name="milestone-md"]'), "## 上线检查\n- 全量回归")
    await click(buttonWith("保存里程碑", createForm ?? detail))
    await flush()
    expect(detail.textContent).toContain("已创建里程碑 GA 发布")
    const createdCard = detail.querySelector('[data-milestone-id="MIL-3"]')
    expect(createdCard?.textContent).toContain("GA 发布")
    expect(createdCard?.textContent).toContain("2027-02-15")
    expect(createdCard?.textContent).toContain("上线检查")
    expect((await source.getMilestoneForEditor?.("MIL-3"))?.md).toContain("全量回归")

    await click(buttonWith("编辑", createdCard))
    await flush()
    const editForm = detail.querySelector('[data-milestone-form="edit"]')
    expect(editForm?.querySelector<HTMLInputElement>('input[name="milestone-title"]')?.value).toBe("GA 发布")
    await setValue(editForm?.querySelector('input[name="milestone-title"]'), "GA 发布 2")
    await setValue(editForm?.querySelector('input[name="milestone-target"]'), "2027-03-01")
    await setValue(editForm?.querySelector('textarea[name="milestone-md"]'), "## 更新说明\n- 回归完成")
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
    await setValue(form?.querySelector('textarea[name="milestone-md"]'), "冲突后保留的草稿")

    // Another writer advances the body revision after this editor opened.
    const current = await source.getMilestoneForEditor?.("MIL-1")
    await source.updateMilestoneContent?.({ milestoneId: "MIL-1", baseContentRev: current?.contentRev ?? 0, md: "外部先写入的正文" })
    await click(buttonWith("保存里程碑", form ?? detail))
    await flush()
    expect(detail.textContent).toContain("冲突")
    const retryForm = detail.querySelector('[data-milestone-form="edit"]')
    expect(retryForm).toBeTruthy()
    expect(retryForm?.querySelector<HTMLTextAreaElement>('textarea[name="milestone-md"]')?.value).toBe("冲突后保留的草稿")
    expect((await source.listMilestones?.("PRJ-1"))?.find(entry => entry.id === "MIL-1")).toMatchObject({ rev: 2, contentRev: 2, md: "外部先写入的正文" })

    await click(buttonWith("保存里程碑", retryForm ?? detail))
    await flush()
    expect(detail.querySelector('[data-milestone-form="edit"]')).toBeNull()
    expect(detail.querySelector('[data-milestone-id="MIL-1"]')?.textContent).toContain("冲突后保留的草稿")
    expect((await source.listMilestones?.("PRJ-1"))?.find(entry => entry.id === "MIL-1")?.md).toBe("冲突后保留的草稿")
  })

  it("keeps milestone editing read-only on an archived project", async () => {
    const source = createSampleIssueSource()
    await render(source)
    await click(buttonWith("Matter 客户端 v2"))
    await flush()
    const detail = container.querySelector('[data-matter-project-detail="PRJ-1"]')!
    await click(buttonWith("归档项目", detail))
    await flush()
    expect(buttonWith("新增里程碑", detail)).toBeUndefined()
    const card = detail.querySelector('[data-milestone-id="MIL-1"]')
    expect(buttonWith("编辑", card ?? detail)).toBeUndefined()
    expect(buttonWith("删除", card ?? detail)).toBeUndefined()
    expect(buttonWith("上移", card ?? detail)).toBeUndefined()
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
    await setValue(form?.querySelector('textarea[name="update-md"]'), "## 本周进展\n接口联调有风险")
    await click(buttonWith("发布更新", form ?? detail))
    await flush()
    expect(detail.textContent).toContain("已发布进展更新")
    const firstCard = detail.querySelector('[data-update-id="PUP-1"]')
    expect(firstCard?.textContent).toContain("有风险")
    expect(firstCard?.textContent).toContain("接口联调有风险")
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
    await setValue(secondForm?.querySelector('textarea[name="update-md"]'), "第二次更新")
    await click(buttonWith("发布更新", secondForm ?? detail))
    await flush()
    expect(Array.from(detail.querySelectorAll("[data-update-id]")).map(card => card.getAttribute("data-update-id"))).toEqual(["PUP-2", "PUP-1"])
    expect(detail.textContent).toContain("偏离轨道")

    const olderCard = detail.querySelector('[data-update-id="PUP-1"]')
    await click(buttonWith("编辑", olderCard))
    await flush()
    const editForm = detail.querySelector('[data-update-form="edit"]')
    await setValue(editForm?.querySelector('select[name="update-health"]'), "on-track")
    await setValue(editForm?.querySelector('textarea[name="update-md"]'), "修订：风险已缓解")
    await click(buttonWith("保存", editForm ?? detail))
    await flush()
    expect(detail.textContent).toContain("已更新进展更新")
    const editedList = await source.listUpdates?.("PRJ-1")
    expect(editedList?.find(entry => entry.id === "PUP-1")).toMatchObject({
      health: "on-track", md: "修订：风险已缓解", rev: 2, contentRev: 2,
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
      "progress", "milestones", "overview", "updates", "attributes",
    ])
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
    await click(buttonWith("归档项目", detail))
    await flush()
    expect(buttonWith("写进展", detail)).toBeUndefined()
    expect(detail.querySelector("[data-update-id]")).toBeNull()
  })
})
