// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { MatterIssueSource } from "../src/client/contract/index.ts"
import { createTranslator, en } from "../src/client/locale.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import {
  addView,
  defaultViewState,
  patchView,
  saveViewState,
  VIEW_STORAGE_KEY,
  type IssueViewConfig,
  type IssueViewState,
} from "../src/client/views.ts"
import { RailIssueList } from "../src/client/views/RailIssueList.tsx"
import { RailProjectList } from "../src/client/views/RailProjectList.tsx"
import { MatterCentralPage } from "../src/client/views/MatterCentralPage.tsx"
import { installDomShims } from "./dom-env.ts"

const t = createTranslator()
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  installDomShims()
  window.localStorage.clear()
  window.history.replaceState(null, "", "/")
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  window.history.replaceState(null, "", "/")
})

async function flush(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 8; index += 1) await Promise.resolve()
  })
}

async function render(node: React.ReactNode): Promise<void> {
  await act(async () => { root.render(node) })
  await flush()
}

async function click(element: Element | null | undefined): Promise<void> {
  expect(element).toBeTruthy()
  await act(async () => { element?.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
}

/** Build a view state with two saved views: the built-in "all" one and a filtered "todo only" one. */
function twoViewState(): IssueViewState {
  const base = defaultViewState("全部工单")
  const withView = addView(
    patchView(base, base.views[0]!.id, { sort: "priority", sortDir: "asc" }),
    base.views[0]!,
    () => "视图 2",
  )
  const filtered: IssueViewConfig = {
    ...withView.view,
    id: "todo-only",
    name: "待办",
    filter: { logic: "and", conditions: [{ field: "status", op: "is", value: "todo" }] },
  }
  return { views: [withView.state.views[0]!, filtered], activeId: "all" }
}

function railProps(source: MatterIssueSource, extra: Partial<{ selectPanel: (id: string) => void; panelId: string }> = {}) {
  const selected: string[] = []
  return {
    selected,
    props: {
      source,
      t,
      selectPanel: (id: string) => { selected.push(id); extra.selectPanel?.(id) },
      panelId: extra.panelId ?? "matter-issues",
    },
  }
}

describe("RailIssueList", () => {
  it("renders only the active view's work items (filter + sort) and switches the view read-only", async () => {
    const state = twoViewState()
    saveViewState(state)
    const source = createSampleIssueSource()
    const { props } = railProps(source)
    await render(<RailIssueList {...props} />)

    const rail = container.querySelector('[data-rail-list="matter-issues"]')
    expect(rail).toBeTruthy()
    // The fork prints the panel heading; the rail list never repeats a title.
    expect(container.querySelector('[data-rail-list-title]')).toBeNull()
    const rowIds = () => Array.from(container.querySelectorAll<HTMLElement>("[data-rail-issue-row]")).map((row) => row.getAttribute("data-rail-issue-row"))
    // Sort=priority/asc: p1 items first (input order on ties), then p2.
    expect(rowIds()).toEqual(["ISS-21", "ISS-18", "ISS-11", "ISS-9", "ISS-4", "ISS-22", "ISS-23", "ISS-19", "ISS-6"])
    expect(container.querySelector('[data-rail-view="all"]')?.getAttribute("aria-current")).toBe("true")
    expect(container.querySelector('[data-rail-view="todo-only"]')?.getAttribute("aria-current")).toBeNull()

    // Switching to the filtered view narrows the rows to todo items only; the active view is persisted.
    await click(container.querySelector('[data-rail-view="todo-only"]'))
    expect(rowIds()).toEqual(["ISS-21", "ISS-22", "ISS-23"])
    expect(container.querySelector('[data-rail-view="todo-only"]')?.getAttribute("aria-current")).toBe("true")
    expect(container.querySelector('[data-rail-view="all"]')?.getAttribute("aria-current")).toBeNull()
    const stored = JSON.parse(window.localStorage.getItem(VIEW_STORAGE_KEY) ?? "{}") as { activeId?: string }
    expect(stored.activeId).toBe("todo-only")

    // The rail never creates, renames or deletes views.
    const buttons = Array.from(container.querySelectorAll("button")).map((button) => button.getAttribute("aria-label") ?? button.textContent ?? "")
    expect(buttons.some((label) => /新建|重命名|删除/.test(label))).toBe(false)
  })

  it("opens the clicked work item in the main panel without switching panels away", async () => {
    saveViewState(defaultViewState("全部工单"))
    const source = createSampleIssueSource()
    const { props, selected } = railProps(source)
    const opened: string[] = []
    const onOpen = (event: Event) => { opened.push(String((event as CustomEvent).detail)) }
    window.addEventListener("matter:open-issue", onOpen)
    try {
      await render(<RailIssueList {...props} />)
      await click(container.querySelector('[data-rail-issue-row="ISS-18"]'))
      expect(selected).toEqual(["matter-issues"])
      expect(opened).toEqual(["ISS-18"])
      expect(new URLSearchParams(window.location.search).get("issue")).toBe("ISS-18")
      expect(container.querySelector('[data-rail-issue-row="ISS-18"]')?.getAttribute("aria-current")).toBe("true")
    } finally {
      window.removeEventListener("matter:open-issue", onOpen)
    }
  })

  it("shows loading, empty and error+retry states with status/alert roles", async () => {
    saveViewState(defaultViewState("全部工单"))
    const base = createSampleIssueSource()

    // Empty: the source returns no work items.
    await render(<RailIssueList {...railProps({ ...base, list: () => Promise.resolve([]) }).props} />)
    const empty = container.querySelector('[data-rail-list="matter-issues"] [role="status"]')
    expect(empty?.textContent).toContain("当前视图下没有工单")

    // Error: the source rejects; retry re-reads and recovers.
    let calls = 0
    const flaky: MatterIssueSource = {
      ...base,
      list: () => {
        calls += 1
        return calls === 1 ? Promise.reject(new Error("boom")) : Promise.resolve([])
      },
    }
    await render(<RailIssueList {...railProps(flaky).props} />)
    const alert = container.querySelector('[data-rail-list="matter-issues"] [role="alert"]')
    expect(alert?.textContent).toContain("加载失败: boom")
    await click(alert?.querySelector("button"))
    await flush()
    expect(calls).toBe(2)
    expect(container.querySelector('[data-rail-list="matter-issues"] [role="status"]')?.textContent).toContain("当前视图下没有工单")

    // Loading: an unresolved read keeps the status row with loading copy.
    await render(<RailIssueList {...railProps({ ...base, list: () => new Promise(() => undefined) }).props} />)
    expect(container.querySelector('[data-rail-list="matter-issues"] [role="status"]')?.textContent).toContain("正在加载")
  })

  it("keeps English copy free of CJK", async () => {
    saveViewState(defaultViewState("All work items"))
    const source = createSampleIssueSource()
    const english = {
      ...source,
      list: () => Promise.resolve([{
        id: "ISS-1", workspaceId: "default", title: "Ship rail list", status: "todo", issueType: "task",
        areas: [], labels: [], rev: 1, contentRev: 1, createdAt: 1, updatedAt: 1,
      }]),
    }
    await render(<RailIssueList {...railProps(english).props} t={createTranslator(en)} />)
    const text = container.querySelector('[data-rail-list="matter-issues"]')?.textContent ?? ""
    expect(text).toContain("All work items")
    expect(text).toContain("Ship rail list")
    expect(/[\u3400-\u9fff]/.test(text)).toBe(false)
  })
})

describe("RailProjectList", () => {
  it("lists projects from the shared source and opens the clicked project detail in the main panel", async () => {
    const base = createSampleIssueSource()
    const { props, selected } = railProps(base, { panelId: "matter-projects" })
    const opened: string[] = []
    const onOpen = (event: Event) => { opened.push(String((event as CustomEvent).detail)) }
    window.addEventListener("matter:open-project", onOpen)
    try {
      await render(<RailProjectList {...props} />)
      expect(container.querySelector('[data-rail-list="matter-projects"]')).toBeTruthy()
      expect(container.querySelector('[data-rail-list-title]')).toBeNull()
      const rows = Array.from(container.querySelectorAll<HTMLElement>("[data-rail-project-row]"))
      expect(rows.map((row) => row.getAttribute("data-rail-project-row"))).toEqual(["PRJ-1", "PRJ-2"])
      expect(rows[0]?.textContent).toContain("Matter 客户端 v2")

      await click(container.querySelector('[data-rail-project-row="PRJ-2"]'))
      expect(selected).toEqual(["matter-projects"])
      expect(opened).toEqual(["PRJ-2"])
      expect(new URLSearchParams(window.location.search).get("project")).toBe("PRJ-2")
      expect(container.querySelector('[data-rail-project-row="PRJ-2"]')?.getAttribute("aria-current")).toBe("true")
    } finally {
      window.removeEventListener("matter:open-project", onOpen)
    }
  })

  it("hides archived/trashed projects, shows the empty state, and shows error+retry", async () => {
    const base = createSampleIssueSource()
    const archivedList = await base.listProjects!()
    expect(archivedList.length).toBeGreaterThan(0)

    // Empty once archived and trashed rows are excluded.
    const onlyArchived: MatterIssueSource = {
      ...base,
      listProjects: () => Promise.resolve(archivedList.map((project) => ({ ...project, archivedAt: 1 }))),
    }
    await render(<RailProjectList {...railProps(onlyArchived, { panelId: "matter-projects" }).props} />)
    expect(container.querySelector('[data-rail-list="matter-projects"] [role="status"]')?.textContent).toContain("还没有项目")

    // Error + retry.
    let calls = 0
    const flaky: MatterIssueSource = {
      ...base,
      listProjects: () => {
        calls += 1
        return calls === 1 ? Promise.reject(new Error("nope")) : Promise.resolve(archivedList)
      },
    }
    await render(<RailProjectList {...railProps(flaky, { panelId: "matter-projects" }).props} />)
    const alert = container.querySelector('[data-rail-list="matter-projects"] [role="alert"]')
    expect(alert?.textContent).toContain("加载失败: nope")
    await click(alert?.querySelector("button"))
    await flush()
    expect(calls).toBe(2)
    expect(container.querySelectorAll("[data-rail-project-row]").length).toBe(archivedList.length)

    // Missing listProjects port reports an error state as well.
    const { listProjects: _drop, ...withoutPort } = base
    await render(<RailProjectList {...railProps(withoutPort, { panelId: "matter-projects" }).props} />)
    expect(container.querySelector('[data-rail-list="matter-projects"] [role="alert"]')).toBeTruthy()
  })

  it("keeps English copy free of CJK", async () => {
    const base = createSampleIssueSource()
    const english: MatterIssueSource = {
      ...base,
      listProjects: () => Promise.resolve([{
        id: "PRJ-1", workspaceId: "default", key: "ALPHA", title: "Alpha", status: "active", rev: 1, createdAt: 1, updatedAt: 1,
      }]),
    }
    await render(<RailProjectList {...railProps(english, { panelId: "matter-projects" }).props} t={createTranslator(en)} />)
    const text = container.querySelector('[data-rail-list="matter-projects"]')?.textContent ?? ""
    expect(text).toContain("Alpha")
    expect(/[\u3400-\u9fff]/.test(text)).toBe(false)
  })
})

describe("rail ↔ main panel sync", () => {
  it("opens an issue detail in an already mounted issues panel when the rail row is clicked", async () => {
    saveViewState(defaultViewState("全部工单"))
    const source = createSampleIssueSource()
    const { props } = railProps(source)
    await render(
      <div>
        <RailIssueList {...props} />
        <MatterCentralPage domain="issues" source={source} sourceKind="sample" t={t} />
      </div>,
    )
    // The central panel starts on the list; clicking a rail row opens that issue's detail page.
    expect(document.querySelector("[data-matter-detail-view]")).toBeNull()
    await click(document.querySelector('[data-rail-issue-row="ISS-18"]'))
    await flush()
    expect(document.querySelector('[data-matter-detail-view="open"]')).toBeTruthy()
    expect(document.querySelector('[data-matter-detail="ISS-18"]')).toBeTruthy()
    // Returning to the list clears the rail row highlight through the selection event.
    const back = Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent?.trim() === "工单")
    await click(back)
    await flush()
    expect(document.querySelector('[data-matter-detail-view]')).toBeNull()
    expect(document.querySelector('[data-rail-issue-row="ISS-18"]')?.getAttribute("aria-current")).toBeNull()
  })

  it("opens a project detail in an already mounted projects panel when the rail row is clicked", async () => {
    const source = createSampleIssueSource()
    const { props } = railProps(source, { panelId: "matter-projects" })
    await render(
      <div>
        <RailProjectList {...props} />
        <MatterCentralPage domain="projects" source={source} sourceKind="sample" t={t} />
      </div>,
    )
    expect(document.querySelector("[data-matter-project-detail]")).toBeNull()
    await click(document.querySelector('[data-rail-project-row="PRJ-1"]'))
    await flush()
    await flush()
    expect(document.querySelector('[data-matter-detail-view="open"]')).toBeTruthy()
    expect(document.querySelector('[data-matter-project-detail="PRJ-1"]')).toBeTruthy()
  })

  it("keeps the rail and the mounted issues panel on the same saved view when either side switches", async () => {
    saveViewState(twoViewState())
    const source = createSampleIssueSource()
    const { props } = railProps(source)
    await render(
      <div>
        <RailIssueList {...props} />
        <MatterCentralPage domain="issues" source={source} sourceKind="sample" t={t} />
      </div>,
    )
    const mainRows = () => Array.from(document.querySelectorAll<HTMLElement>('[data-matter-list="issues"] li'))
    expect(mainRows().length).toBe(9)

    // Rail switches to the filtered view: the main list narrows to the same three rows.
    await click(document.querySelector('[data-rail-view="todo-only"]'))
    await flush()
    await flush()
    expect(mainRows().length).toBe(3)
    expect(document.querySelectorAll("[data-rail-issue-row]").length).toBe(3)

    // Main toolbar switches back to the built-in view: the rail rows follow.
    const allTab = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
      .find((tab) => tab.textContent?.includes("全部工单"))
    await click(allTab)
    await flush()
    await flush()
    expect(mainRows().length).toBe(9)
    expect(document.querySelectorAll("[data-rail-issue-row]").length).toBe(9)
    expect(document.querySelector('[data-rail-view="all"]')?.getAttribute("aria-current")).toBe("true")
  })

})
