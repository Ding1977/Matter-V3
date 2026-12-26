// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createTranslator } from "../src/client/locale.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import type { MatterIssueSource } from "../src/client/contract/index.ts"
import { installDomShims } from "./dom-env.ts"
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
  document.body.querySelectorAll('[role="dialog"]').forEach(node => { node.remove() })
})

async function flush(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 8; index += 1) await Promise.resolve()
  })
}

async function click(element: Element | null | undefined): Promise<void> {
  expect(element).toBeTruthy()
  await act(async () => {
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  })
}

async function type(input: HTMLInputElement | null | undefined, value: string): Promise<void> {
  expect(input).toBeTruthy()
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set
  await act(async () => {
    setter?.call(input, value)
    input?.dispatchEvent(new Event("input", { bubbles: true }))
    input?.dispatchEvent(new Event("change", { bubbles: true }))
  })
}

function buttonWith(text: string, scope: ParentNode = container): HTMLButtonElement | undefined {
  return Array.from(scope.querySelectorAll("button"))
    .find(button => button.textContent?.includes(text) === true || button.getAttribute("aria-label") === text)
}

async function openProject(source = createSampleIssueSource()): Promise<void> {
  await act(async () => {
    root.render(<MatterCentralPage domain="projects" source={source} sourceKind="sample" t={t} />)
  })
  await flush()
  await click(buttonWith("Matter 客户端 v2"))
  await flush()
}

describe("Project v3 page tabs, saved views, trash and evidence", () => {
  it("switches from overview to project work-item views with a forced project filter", async () => {
    await openProject()
    expect(container.querySelector('[data-project-page-tab="overview"]')?.getAttribute("aria-selected")).toBe("true")
    expect(container.querySelector('[data-project-issue-tabs]')).toBeNull()
    await click(container.querySelector('[data-project-page-tab="issues"]'))
    await flush()
    expect(container.querySelector('[data-project-page-tab="issues"]')?.getAttribute("aria-selected")).toBe("true")
    const issueTabs = container.querySelector('[data-project-issue-tabs]')
    expect(issueTabs).toBeTruthy()
    const rows = Array.from(container.querySelectorAll('[data-matter-list="project-issues"] [data-issue-id]'))
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.some(row => row.getAttribute("data-issue-id") === "ISS-21")).toBe(true)

    // The project work-item view is a plain list: the only tabs are the page tabs
    // (moved into this row); there are no saved-view tabs or reorder controls.
    const rowTabs = Array.from(issueTabs?.querySelectorAll('[role="tab"]') ?? [])
    expect(rowTabs.map(tab => tab.getAttribute("data-project-page-tab"))).toEqual(["overview", "issues"])
    const toolbar = issueTabs?.querySelector('[class*="toolbar"]')
    expect(toolbar?.querySelector('[data-project-page-tab="issues"]')).toBeTruthy()
    expect(issueTabs?.querySelector('button[aria-label="新建视图"]')).toBeNull()
    expect(issueTabs?.querySelector('[data-project-view-reorder]')).toBeNull()
    // The action group sits on the page-tab row with single-icon buttons like the issues toolbar.
    for (const label of [t("searchLabel"), t("filterLabel"), t("displayLabel"), t("linkIssueAdd"), t("createIssue")]) {
      const action = toolbar?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
      expect(action).toBeTruthy()
      expect(action?.textContent?.trim()).toBe("")
      expect(action?.querySelector("svg")).toBeTruthy()
    }
  })

  it("creates a work item from the project work-item tab with the current project preselected", async () => {
    const base = createSampleIssueSource()
    const create = vi.fn((request: Parameters<MatterIssueSource["create"]>[0]) => base.create(request))
    const source: MatterIssueSource = { ...base, create }
    await openProject(source)
    await click(buttonWith("文档与知识库接入"))
    await flush()
    await click(container.querySelector('[data-project-page-tab="issues"]'))
    await flush()
    const empty = container.querySelector('[data-project-issues-empty]')
    expect(empty).toBeTruthy()
    expect(empty?.querySelector('[data-project-issue-create]')?.textContent).toContain(t("createIssue"))
    expect(empty?.querySelector('[data-project-issue-link]')?.textContent).toContain(t("linkIssueAdd"))
    expect(container.querySelector('[data-project-issue-tabs] [data-project-issue-create]')).toBeTruthy()

    await click(empty?.querySelector('[data-project-issue-create]'))
    await flush()
    const dialog = document.body.querySelector<HTMLElement>(`[role="dialog"][aria-label="${t("createIssue")}"]`)
    expect(dialog).toBeTruthy()
    // The project pill starts on the current project.
    expect(dialog?.querySelector('button[aria-label="项目"]')?.textContent).toContain("文档与知识库接入")
    await type(dialog?.querySelector<HTMLInputElement>('input[aria-label="工单标题"]'), "项目内新工单")
    await click(dialog?.querySelector<HTMLButtonElement>('button[type="submit"]'))
    await flush()
    await flush()
    expect(create).toHaveBeenCalledTimes(1)
    expect(create.mock.calls[0]?.[0]).toMatchObject({ title: "项目内新工单", projectId: "PRJ-2" })
    expect(document.body.querySelector(`[role="dialog"][aria-label="${t("createIssue")}"]`)).toBeNull()
    const rows = Array.from(container.querySelectorAll('[data-matter-list="project-issues"] [data-issue-id]'))
    expect(rows.some(row => row.textContent?.includes("项目内新工单"))).toBe(true)
    // Creating stays on the project work-item list rather than replacing the project page.
    expect(container.querySelector('[data-matter-project-detail="PRJ-2"]')).toBeTruthy()
  })

  it("links existing work items into the project from the empty state", async () => {
    const base = createSampleIssueSource()
    const updateIssue = vi.fn((request: Parameters<NonNullable<MatterIssueSource["updateIssue"]>>[0]) => base.updateIssue!(request))
    const source: MatterIssueSource = { ...base, updateIssue }
    await openProject(source)
    await click(buttonWith("文档与知识库接入"))
    await flush()
    await click(container.querySelector('[data-project-page-tab="issues"]'))
    await flush()
    await click(container.querySelector('[data-project-issues-empty] [data-project-issue-link]'))
    await flush()
    await flush()
    const dialog = document.body.querySelector<HTMLElement>('[data-project-link-issues-dialog]')
    expect(dialog).toBeTruthy()
    expect(dialog?.querySelector('[data-link-issue-id="ISS-21"]')).toBeTruthy()
    // Search filters the candidate checklist by id or title.
    const search = dialog?.querySelector<HTMLInputElement>('input[name="project-link-issue-search"]')
    await type(search, "ISS-21")
    expect(dialog?.querySelectorAll("[data-link-issue-id]")).toHaveLength(1)
    await click(dialog?.querySelector('[data-link-issue-id="ISS-21"] input[type="checkbox"]'))
    await flush()
    expect(dialog?.querySelector<HTMLButtonElement>('button:last-child')?.disabled).toBe(false)
    await click(Array.from(dialog?.querySelectorAll<HTMLButtonElement>("button") ?? [])
      .find(button => button.textContent?.includes(t("linkIssueConfirm", { count: 1 }))))
    await flush()
    await flush()
    expect(updateIssue).toHaveBeenCalledTimes(1)
    expect(updateIssue.mock.calls[0]?.[0]).toMatchObject({
      issueId: "ISS-21",
      patch: { projectId: "PRJ-2" },
    })
    expect(document.body.querySelector("[data-project-link-issues-dialog]")).toBeNull()
    expect((await source.list?.())?.find(issue => issue.id === "ISS-21")?.projectId).toBe("PRJ-2")
    const rows = Array.from(container.querySelectorAll('[data-matter-list="project-issues"] [data-issue-id]'))
    expect(rows.some(row => row.getAttribute("data-issue-id") === "ISS-21")).toBe(true)
  })

  it("trashes a project from the top bar and returns to the list, then adds an external link in documents", async () => {
    const source = createSampleIssueSource()
    await openProject(source)
    await click(buttonWith(t("projectLinkAdd")))
    await flush()
    const linkInput = container.querySelector<HTMLInputElement>('input[name="project-link-url"]')
    await type(linkInput, "https://example.com/spec")
    await click(buttonWith(t("projectLinkAdd")))
    await flush()
    expect(container.querySelector('[data-project-links] a')?.getAttribute("href")).toBe("https://example.com/spec")

    await click(container.querySelector('[data-matter-detail-topbar] button[aria-label="' + t("detailMoreActions") + '"]'))
    await flush()
    const trashItem = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
      .find(button => button.textContent?.trim() === t("deleteProjectTitle"))
    await click(trashItem)
    await flush()
    expect(document.body.querySelector('[data-matter-delete-project-dialog]')).toBeTruthy()
    const confirm = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'))
      .find(button => button.textContent?.trim() === t("deleteIssueConfirmAction"))
    await click(confirm)
    await flush()
    expect(container.querySelector('[data-matter-list="projects"] [data-project-id="PRJ-1"]')).toBeNull()
    const listed = await source.listProjects?.({ includeDeleted: true })
    expect(listed?.find(entry => entry.id === "PRJ-1")?.deletedAt).toBeTypeOf("number")
  })

  it("omits the retired evidence block and workspace pointer from the project overview", async () => {
    const base = createSampleIssueSource()
    const openWorkspaceHub = vi.fn()
    const source = {
      ...base,
      async listProjects(options?: { readonly includeArchived?: boolean; readonly includeDeleted?: boolean }) {
        const list = await base.listProjects!(options)
        return list.map(project => project.id === "PRJ-1" ? { ...project, dshWorkspaceId: "ws-demo" } : project)
      },
      openWorkspaceHub,
    }
    await openProject(source)
    expect(container.querySelector('[data-project-evidence]')).toBeNull()
    expect(container.querySelector('[data-project-workspace-link]')).toBeNull()
    expect(container.querySelector('[data-evidence-todo]')).toBeNull()
    expect(container.textContent).not.toContain(t("projectEvidence"))
    expect(container.textContent).not.toContain(t("evidenceTodos"))
    expect(openWorkspaceHub).not.toHaveBeenCalled()
  })
})
