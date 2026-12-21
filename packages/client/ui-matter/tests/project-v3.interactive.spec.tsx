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
    expect(container.querySelector('[data-project-issue-tabs]')).toBeTruthy()
    const rows = Array.from(container.querySelectorAll('[data-matter-list="project-issues"] [data-issue-id]'))
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.some(row => row.getAttribute("data-issue-id") === "ISS-21")).toBe(true)

    // The built-in view is always present and cannot be deleted.
    const tabs = Array.from(container.querySelectorAll('[data-project-issue-tabs] [role="tab"]'))
    expect(tabs[0]?.textContent).toContain(t("projectIssuesAll"))
    // Only user views carry a delete button; the built-in view is protected.
    expect(container.querySelector('[data-project-issue-tabs] button[aria-label^="删除视图"]')).toBeNull()
  })

  it("creates, renames and persists a project work-item saved view through the source", async () => {
    const source = createSampleIssueSource()
    await openProject(source)
    await click(container.querySelector('[data-project-page-tab="issues"]'))
    await flush()
    await click(container.querySelector('[data-project-issue-tabs] button[aria-label="新建视图"]'))
    await flush()
    const rename = container.querySelector('input[aria-label="视图名称"]')
    expect(rename).toBeTruthy()
    await type(rename as HTMLInputElement, "进行中")
    await act(async () => {
      rename?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    })
    await flush()
    const saved = await source.listViews?.({ scopeKind: "project", scopeId: "PRJ-1" })
    expect(saved?.map(view => view.name)).toContain("进行中")
    const tabs = Array.from(container.querySelectorAll('[data-project-issue-tabs] [role="tab"]'))
    expect(tabs.some(tab => tab.textContent?.includes("进行中"))).toBe(true)
  })

  it("trashes a project from the top bar and returns to the list, then adds an external link in documents", async () => {
    const source = createSampleIssueSource()
    await openProject(source)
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

  it("reorders saved project work-item view tabs from the toolbar reorder entry", async () => {
    const source = createSampleIssueSource()
    await openProject(source)
    await click(container.querySelector('[data-project-page-tab="issues"]'))
    await flush()
    // Create two saved views through the shared toolbar.
    for (const name of ["视图 A", "视图 B"]) {
      await click(container.querySelector('[data-project-issue-tabs] button[aria-label="新建视图"]'))
      await flush()
      const rename = container.querySelector<HTMLInputElement>('input[aria-label="视图名称"]')
      expect(rename).toBeTruthy()
      await type(rename, name)
      await act(async () => {
        rename?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
      })
      await flush()
    }
    expect((await source.listViews?.({ scopeKind: "project", scopeId: "PRJ-1" }))?.map(view => view.name)).toEqual(["视图 A", "视图 B"])
    // The active "视图 B" can move earlier, swapping the server order.
    const earlier = container.querySelector<HTMLButtonElement>('[data-project-view-reorder="earlier"]')
    expect(earlier?.disabled).toBe(false)
    await click(earlier)
    await flush()
    expect((await source.listViews?.({ scopeKind: "project", scopeId: "PRJ-1" }))?.map(view => view.name)).toEqual(["视图 B", "视图 A"])
    const tabNames = Array.from(container.querySelectorAll('[data-project-issue-tabs] [role="tab"]')).map(tab => tab.textContent ?? "")
    expect(tabNames.findIndex(text => text.includes("视图 B"))).toBeLessThan(tabNames.findIndex(text => text.includes("视图 A")))
    const later = container.querySelector<HTMLButtonElement>('[data-project-view-reorder="later"]')
    expect(later?.disabled).toBe(false)
    expect(container.querySelector<HTMLButtonElement>('[data-project-view-reorder="earlier"]')?.disabled).toBe(true)
  })

  it("navigates from a project DSH workspace pointer to the runtime workspace hub", async () => {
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
    const link = container.querySelector<HTMLButtonElement>('[data-project-workspace-link="ws-demo"]')
    expect(link).toBeTruthy()
    await click(link)
    expect(openWorkspaceHub).toHaveBeenCalledWith("ws-demo")
  })

  it("renders project icon, color, summary and the stale health badge in the detail header", async () => {
    const base = createSampleIssueSource()
    const source: MatterIssueSource = {
      ...base,
      listProjects: async (options) => (await base.listProjects?.(options) ?? [])
        .map(project => project.id === "PRJ-1" ? { ...project, healthStale: true } : project),
    }
    await openProject(source)
    const header = container.querySelector('[data-matter-project-detail="PRJ-1"] [data-ui-template="header"]')
    expect(header?.querySelector('[data-project-header-color="blue"]')).toBeTruthy()
    expect(header?.querySelector('[data-project-header-icon="🚀"]')?.textContent).toBe("🚀")
    expect(header?.querySelector('[data-project-header-summary]')?.textContent).toContain("打通工单、项目与文档的桌面协作主链路")
    expect(header?.querySelector('[data-project-header-health-stale]')?.textContent).toContain(t("projectHealthStale"))
  })

  it("marks PR links, session links and todo projection unavailable separately from empty evidence", async () => {
    const source: MatterIssueSource = { ...createSampleIssueSource() }
    delete (source as { get?: unknown }).get
    delete source.getIssueSessions
    delete source.getSessionTimeline
    await openProject(source)
    const evidence = container.querySelector('[data-project-evidence]')
    expect(evidence?.querySelector('[data-evidence-gap]')).toBeTruthy()
    expect(evidence?.querySelector('[data-evidence-prs-unavailable]')?.textContent).toContain("未接入")
    expect(evidence?.querySelector('[data-evidence-sessions-unavailable]')?.textContent).toContain("未接入")
    expect(evidence?.querySelector('[data-evidence-todos-unavailable]')?.textContent).toContain("未接入")
    expect(evidence?.querySelector('[data-evidence-pr]')).toBeNull()
    expect(evidence?.querySelector('[data-evidence-session]')).toBeNull()
    expect(evidence?.querySelector('[data-evidence-todo]')).toBeNull()
  })

  it("localizes project activity events and loads older pages from the cursor", async () => {
    const base = createSampleIssueSource()
    const requests: Array<{ readonly projectId: string; readonly beforeSeq?: number; readonly limit?: number }> = []
    const source: MatterIssueSource = {
      ...base,
      listProjectActivity: async (request) => {
        requests.push(request)
        if (request.beforeSeq === undefined) {
          return {
            items: [
              { id: "act-3", source: "matter", kind: "event", eventType: "project-milestone/created", seq: 3, actorId: "owner", at: 3000 },
              { id: "act-2", source: "matter", kind: "event", eventType: "project/created", seq: 2, actorId: "owner", at: 2000 },
            ],
            nextBeforeSeq: 2,
          }
        }
        return {
          items: [{ id: "act-1", source: "matter", kind: "event", eventType: "project/changed", seq: 1, actorId: "owner", at: 1000 }],
        }
      },
    }
    await openProject(source)
    const activity = container.querySelector("[data-project-activity]")
    expect(activity?.textContent).toContain("创建里程碑")
    expect(activity?.textContent).toContain("创建项目")
    expect(activity?.textContent).not.toContain("project-milestone/created")
    expect(requests[0]).toMatchObject({ projectId: "PRJ-1" })
    const more = activity?.querySelector<HTMLButtonElement>("[data-project-activity-more]")
    expect(more).toBeTruthy()
    await click(more)
    await flush()
    expect(requests[1]).toMatchObject({ projectId: "PRJ-1", beforeSeq: 2 })
    expect(activity?.textContent).toContain("修改项目")
    expect(activity?.querySelector("[data-project-activity-more]")).toBeNull()
  })

  it("hides saved-view write controls and skips server writes on archived projects", async () => {
    const base = createSampleIssueSource()
    const deleteView = vi.fn(base.deleteView ?? (() => Promise.reject(new Error("missing deleteView"))))
    const updateView = vi.fn(base.updateView ?? (() => Promise.reject(new Error("missing updateView"))))
    const source: MatterIssueSource = { ...base, deleteView, updateView }
    await openProject(source)
    await click(container.querySelector('[data-project-page-tab="issues"]'))
    await flush()
    await click(container.querySelector('[data-project-issue-tabs] button[aria-label="新建视图"]'))
    await flush()
    const rename = container.querySelector<HTMLInputElement>('input[aria-label="视图名称"]')
    await type(rename, "只读视图")
    await act(async () => {
      rename?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    })
    await flush()
    deleteView.mockClear()
    updateView.mockClear()
    await click(container.querySelector('[data-matter-detail-topbar] button[aria-label="' + t("detailMoreActions") + '"]'))
    await flush()
    const archiveItem = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
      .find(button => button.textContent?.trim() === t("projectArchive"))
    await click(archiveItem)
    await flush()
    expect(container.querySelector('[data-matter-project-detail="PRJ-1"]')?.getAttribute("data-archived")).toBe("true")
    expect(container.querySelector('[data-project-issue-tabs]')).toBeTruthy()
    expect(container.querySelector('[data-project-issue-tabs] button[aria-label^="删除视图"]')).toBeNull()
    expect(container.querySelector('[data-project-issue-tabs] button[aria-label="新建视图"]')).toBeNull()
    expect(container.querySelector('[data-project-view-reorder-group]')).toBeNull()
    expect((await source.listViews?.({ scopeKind: "project", scopeId: "PRJ-1" }))?.map(view => view.name)).toEqual(["只读视图"])
    expect(deleteView).not.toHaveBeenCalled()
    expect(updateView).not.toHaveBeenCalled()
  })

  it("does not count work items with an explicit no-deliverable reason as evidence gaps", async () => {
    const base = createSampleIssueSource()
    const source: MatterIssueSource = {
      ...base,
      list: async (options) => (await base.list(options)).map(issue =>
        issue.id === "ISS-21" ? { ...issue, noDeliverableReason: "评审稿无需交付" } : issue),
    }
    await openProject(source)
    const evidence = container.querySelector("[data-project-evidence]")
    expect(evidence?.querySelector('[data-evidence-gap="ISS-21"]')).toBeNull()
    expect(evidence?.querySelector('[data-evidence-gap="ISS-22"]')).toBeTruthy()
  })

  it("renders the project evidence block with gaps, link roles and an unavailable session bridge", async () => {
    const source = createSampleIssueSource()
    await openProject(source)
    const evidence = container.querySelector('[data-project-evidence]')
    expect(evidence).toBeTruthy()
    expect(evidence?.querySelector('[data-evidence-gaps]')).toBeTruthy()
    expect(evidence?.querySelector('[data-evidence-roles]')).toBeTruthy()
    expect(evidence?.querySelector('[data-evidence-sessions]')).toBeTruthy()
    // The sample source exposes sessions for linked issues instead of leaving the bridge unreadable.
    expect(evidence?.textContent).not.toContain(t("evidenceUnavailable"))
    expect(evidence?.querySelector('[data-evidence-session]')).toBeTruthy()
    // Pull request external links and todo projection summaries are aggregated from the linked work items and sessions.
    expect(evidence?.querySelector('[data-evidence-pr="128"]')?.textContent).toContain("ISS-21")
    expect(evidence?.querySelector('[data-evidence-prs] a')?.getAttribute("href")).toBe("https://github.com/matter-project/matter/pull/128")
    expect(evidence?.querySelector('[data-evidence-todos]')).toBeTruthy()
    expect(evidence?.querySelector('[data-evidence-todo]')?.textContent).toContain("列表页样式与工具栏")
  })
})
