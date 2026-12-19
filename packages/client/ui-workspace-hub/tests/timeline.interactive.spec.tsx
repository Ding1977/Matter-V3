// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { TimelinePanel } from "../src/client/TimelinePanel.tsx"
import { dictionaryFor } from "../src/client/locales.ts"
import { normalizeTimelineView } from "../src/client/timeline.ts"
import type { TimelineViewLike } from "../src/client/types.ts"

; (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  container.remove()
  vi.useRealTimers()
})

const dict = dictionaryFor("zh")

function view(): TimelineViewLike {
  return {
    trees: [{
      id: "t1",
      title: "Ship timeline",
      description: "Release work",
      createdAt: 1_000,
      lastTaskUpdate: 61_000,
      tasks: [
        {
          id: "root", parent: null, title: "Root task", status: "active", done: [0, 1], timeShare: 1,
          description: "Root description", details: "Root details", note: "Root note", updatedAt: 20,
          history: [{ at: 10, title: "Root task", status: "pending", progress: 0, note: "Started" }],
        },
        { id: "child", parent: "root", title: "Child task", status: "done", done: [1, 1], timeShare: 1, updatedAt: 30 },
        { id: "child2", parent: "root", title: "Second child", status: "active", done: [1, 2], timeShare: 1, updatedAt: 35 },
      ],
    }],
    activeTreeId: "t1",
    reports: [
      {
        id: "r1", level: 0, createdAt: 100, start: 10, end: 20, source: "model", toolCount: 3, covered: 2,
        summary: { progress: ["First report"], uncertainties: ["Open question"], userActions: ["Do this"] },
      },
      { id: "r2", level: 1, createdAt: 200, start: 20, end: 80, source: "model", children: ["r1"],
        summary: { progress: ["Second report"] } },
      { id: "r3", level: 0, createdAt: 300, start: 80, end: 90, source: "no-activity", summary: { progress: ["Nothing"] } },
    ],
    annotations: [
      {
        id: "a1", target: { kind: "task", tree: "t1", task: "root" }, text: "Task question", createdAt: 40,
        reply: { text: "Task answer", createdAt: 50 },
      },
      {
        id: "a2", target: { kind: "report", report: "r1" }, text: "Report note", createdAt: 45, reply: null,
      },
      {
        id: "a3", target: { kind: "task", tree: "t1", task: "child" }, text: "Child note", createdAt: 46, reply: null,
      },
      {
        id: "a4", target: { kind: "report", report: "r1" }, text: "Report follow-up", createdAt: 47, reply: null,
      },
      {
        id: "a5", target: { kind: "report", report: "r2" }, text: "Second report note", createdAt: 48, reply: null,
      },
    ],
    error: null,
  }
}

describe("Timeline read view", () => {
  it("normalizes trusted fields and drops malformed records", () => {
    const normalized = normalizeTimelineView({
      trees: [
        "bad",
        {
          id: "t1", title: "Tree", tasks: [
            { id: "a", parent: null, title: "A", status: "weird", done: [1, 0], timeShare: -2, updatedAt: "x" },
            { id: 2, title: "bad" },
          ],
        },
      ],
      reports: [{ id: "r1", source: "model", summary: { progress: ["ok", 3] } }, { nope: true }],
      annotations: [{ id: "n1", target: { kind: "task", task: "a" }, text: "hi", createdAt: 1 }],
      activeTreeId: 5,
    })
    expect(normalized.activeTreeId).toBeNull()
    expect(normalized.trees[0]?.tasks).toHaveLength(1)
    expect(normalized.trees[0]?.tasks[0]).toMatchObject({ status: "pending", done: [0, 1], updatedAt: 0 })
    expect(normalized.reports).toHaveLength(1)
    expect(normalized.annotations).toHaveLength(1)
    expect(normalizeTimelineView(null)).toEqual({ trees: [], annotations: [], activeTreeId: null, reports: [], error: null })
  })

  it("renders task tree progress, collapsible children, and task detail with discussions", async () => {
    await act(async () => {
      root.render(<TimelinePanel view={view()} state="ready" dict={dict} locale="zh" />)
    })
    expect(container.textContent).toContain("时间线")
    expect(container.querySelector("[role=progressbar]")?.getAttribute("aria-valuenow")).toBe("75")
    expect(container.textContent).toContain("Root task")
    expect(container.textContent).toContain("Child task")
    expect(container.textContent).toContain("1/2 项任务已完成")
    const collapse = container.querySelector<HTMLButtonElement>("button[aria-expanded='true']")!
    await act(async () => { collapse.click() })
    expect(container.textContent).not.toContain("Child task")
    expect(container.textContent).not.toContain("Second child")
    await act(async () => { collapse.click() })
    expect(container.textContent).toContain("Child task")
    const titleButton = [...container.querySelectorAll<HTMLButtonElement>("button")]
      .find(button => button.textContent?.includes("Root task"))!
    await act(async () => { titleButton.click() })
    expect(container.textContent).toContain("Root description")
    expect(container.textContent).toContain("Root details")
    expect(container.textContent).toContain("变更历史")
    expect(container.textContent).toContain("Task question")
    expect(container.textContent).toContain("Task answer")
    const back = container.querySelector<HTMLButtonElement>("button[aria-label='返回']")!
    await act(async () => { back.click() })
    expect(container.querySelector("[role=tabpanel]")).not.toBeNull()
  })

  it("renders a done leaf with a full-width done segment and no empty remainder", async () => {
    const doneView: TimelineViewLike = {
      trees: [{
        id: "t1",
        title: "Done tree",
        tasks: [
          { id: "done", parent: null, title: "Finished task", status: "done", done: [1, 1], timeShare: 1, updatedAt: 1 },
        ],
      }],
      activeTreeId: "t1",
      reports: [],
      annotations: [],
      error: null,
    }
    await act(async () => {
      root.render(<TimelinePanel view={doneView} state="ready" dict={dict} locale="zh" />)
    })
    const taskRow = container.querySelector<HTMLButtonElement>("button[data-task-id='done']")!.parentElement!
    const taskDone = taskRow.querySelectorAll<HTMLElement>("[data-part='done']")
    expect(taskDone).toHaveLength(1)
    expect(taskDone[0]!.style.width).toBe("100%")
    expect(taskRow.querySelectorAll("[data-part]")).toHaveLength(1)
    expect(taskRow.textContent).toContain("100.00%")
    const overall = container.querySelector<HTMLElement>("[role=progressbar]")!
    expect(overall.getAttribute("aria-valuenow")).toBe("100")
    expect(overall.querySelectorAll("[data-part]")).toHaveLength(1)
    expect(overall.querySelector<HTMLElement>("[data-part='done']")?.style.width).toBe("100%")
  })

  it("counts only the discussions visible for the open task or report detail", async () => {
    await act(async () => {
      root.render(<TimelinePanel view={view()} state="ready" dict={dict} locale="zh" />)
    })
    const rootTaskButton = [...container.querySelectorAll<HTMLButtonElement>("button")]
      .find(button => button.textContent?.includes("Root task"))!
    await act(async () => { rootTaskButton.click() })
    const taskDetail = container.querySelector<HTMLElement>("article[aria-label='详情']")!
    const taskDiscussionHeading = [...taskDetail.querySelectorAll("h3")]
      .find(heading => heading.textContent?.startsWith("讨论"))!
    expect(taskDiscussionHeading.querySelector("span")?.textContent).toBe("1")
    expect(taskDetail.querySelectorAll("article")).toHaveLength(1)
    expect(taskDetail.textContent).toContain("Task question")
    expect(taskDetail.textContent).not.toContain("Child note")
    expect(taskDetail.textContent).not.toContain("Report note")
    expect(taskDetail.textContent).not.toContain("Report follow-up")
    await act(async () => { taskDetail.querySelector<HTMLButtonElement>("button[aria-label='返回']")!.click() })

    await act(async () => { container.querySelector<HTMLButtonElement>("button[data-tab='reports']")!.click() })
    const firstReportButton = [...container.querySelectorAll<HTMLButtonElement>("button")]
      .find(button => button.textContent?.includes("First report"))!
    await act(async () => { firstReportButton.click() })
    const reportDetail = container.querySelector<HTMLElement>("article[data-level]")!
    const reportDiscussionHeading = [...reportDetail.querySelectorAll("h3")]
      .find(heading => heading.textContent?.startsWith("讨论"))!
    expect(reportDiscussionHeading.querySelector("span")?.textContent).toBe("2")
    expect(reportDetail.querySelectorAll("article")).toHaveLength(2)
    expect(reportDetail.textContent).toContain("Report note")
    expect(reportDetail.textContent).toContain("Report follow-up")
    expect(reportDetail.textContent).not.toContain("Task question")
    expect(reportDetail.textContent).not.toContain("Child note")
    expect(reportDetail.textContent).not.toContain("Second report note")
  })

  it("reveals the ghost scrollbar thumb only during active scrolling", async () => {
    vi.useFakeTimers()
    await act(async () => {
      root.render(<TimelinePanel view={view()} state="ready" dict={dict} locale="zh" />)
    })
    const panel = container.querySelector<HTMLElement>("[data-timeline-panel]")!
    expect(panel.dataset.scrolling).toBeUndefined()
    await act(async () => { panel.dispatchEvent(new Event("scroll")) })
    expect(panel.dataset.scrolling).toBe("true")
    await act(async () => { vi.advanceTimersByTime(899) })
    expect(panel.dataset.scrolling).toBe("true")
    await act(async () => { vi.advanceTimersByTime(1) })
    expect(panel.dataset.scrolling).toBeUndefined()
  })

  it("switches to reports, opens report detail, and supports tab arrow keys", async () => {
    await act(async () => {
      root.render(<TimelinePanel view={view()} state="ready" dict={dict} locale="zh" />)
    })
    const reportsTab = container.querySelector<HTMLButtonElement>("button[data-tab='reports']")!
    expect(reportsTab.textContent).toContain("2")
    await act(async () => { reportsTab.click() })
    expect(container.textContent).toContain("Second report")
    expect(container.textContent).toContain("First report")
    expect(container.textContent).not.toContain("Nothing")
    const reportButton = [...container.querySelectorAll<HTMLButtonElement>("button")]
      .find(button => button.textContent?.includes("First report"))!
    await act(async () => { reportButton.click() })
    expect(container.textContent).toContain("Open question")
    expect(container.textContent).toContain("Do this")
    expect(container.textContent).toContain("Report note")
    const tasksTab = container.querySelector<HTMLButtonElement>("button[data-tab='tasks']")!
    await act(async () => { tasksTab.click() })
    expect(container.querySelector("button[data-tab='tasks']")?.getAttribute("aria-selected")).toBe("true")
    await act(async () => {
      tasksTab.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }))
    })
    expect(container.querySelector("button[data-tab='reports']")?.getAttribute("aria-selected")).toBe("true")
  })

  it("renders empty and error states", async () => {
    await act(async () => {
      root.render(<TimelinePanel view={{ trees: [], activeTreeId: null, reports: [] }} state="ready" dict={dict} locale="zh" />)
    })
    expect(container.textContent).toContain("暂无 Timeline 任务树")
    await act(async () => { container.querySelector<HTMLButtonElement>("button[data-tab='reports']")!.click() })
    expect(container.textContent).toContain("暂无定时报告")
    await act(async () => {
      root.render(<TimelinePanel view={null} state="loading" dict={dict} locale="zh" />)
    })
    expect(container.textContent).toContain("正在加载 Timeline")
  })
})
