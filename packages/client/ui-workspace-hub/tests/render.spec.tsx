import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { HomePage } from "../src/client/HomePage.tsx"
import type { HomeRuntime } from "../src/client/runtime.ts"
import type { SessionListStateView, WorkspaceSnapshotView } from "../src/client/types.ts"

function runtime(locale = "zh"): HomeRuntime {
  return {
    getLocaleSnapshot: () => ({ active: locale, revision: 0 }),
    subscribeLocale: () => () => {},
    getShortcuts: () => [{ id: "workspace-hub.toggle", keys: ["⇧", "⌘", "H"], label: "打开主页", conflicts: [], issue: null }],
    subscribeShortcuts: () => () => {},
    searchResultLimit: 20,
    refreshProjections: async () => {},
    refreshList: async () => {},
    openSession: () => {},
    startSession: () => {},
    pinSession: async () => {},
    unpinSession: async () => {},
    archiveSession: async () => ({ ok: true }),
    unarchiveSession: async () => {},
    createWorkspace: async path => ({ workspaceId: `ws:${path}` }),
    searchSessions: async () => ({ items: [], hasMore: false }),
    getJobsSnapshot: () => ({ rows: {} }),
    subscribeJobs: () => () => {},
    watchJobRows: () => () => {},
    subscribeForgeChangeRequests: () => () => {},
    getOptionalServiceRevision: () => 0,
    subscribeOptionalServices: () => () => {},
    startWorktreeCheck: () => () => {},
  }
}

function render(home: boolean, options: { readonly locale?: string; readonly emptySessions?: boolean; readonly emptyWorkspaces?: boolean } = {}): string {
  const now = Date.now()
  const hasSessions = options.emptySessions !== true
  const states: SessionListStateView = {
    ids: hasSessions ? ["s1"] : [], phase: "ready", byId: hasSessions ? {
      s1: {
        id: "s1", displayTitle: "Fix login", updatedAt: now, running: false, blank: false,
        projectionValues: {},
      },
    } : {},
    projectionsBySession: {
      s1: {
        state: "ready", values: home
          ? {
            timeline: {
              activeTreeId: "t1", trees: [{
                id: "t1", title: "Ship", tasks: [
                  { id: "done", parent: null, title: "Write tests", status: "done", done: [1, 1], timeShare: 1, updatedAt: 1 },
                  { id: "active", parent: null, title: "Fix login", status: "active", done: [1, 2], timeShare: 1, updatedAt: 2 },
                ],
              }], reports: [],
            },
            sessionStats: { turns: 2, steps: 7 },
            tokenUsage: { uncachedInputTokens: 100, outputTokens: 20, cacheReadTokens: 20, cacheWriteTokens: 0 },
            modelSelection: { lastUsed: { provider: "p", model: "deepseek-demo" }, next: null },
          } : {},
      },
    },
  }
  const workspaces: WorkspaceSnapshotView = {
    items: options.emptyWorkspaces === true ? [] : [{ workspaceId: "w1", title: "Matter", path: "/tmp/matter", sessionIds: hasSessions ? ["s1"] : [] }],
    archivedSessionIds: [], pinnedSessionIds: [], phase: "ready",
  }
  const useSessions: any = (selector: any) => selector(states)
  const useWorkspaces: any = (selector: any) => selector(workspaces)
  const useSessionStatus: any = (selector: any) => selector(new Map())
  return renderToStaticMarkup(
    <HomePage useSessions={useSessions} useWorkspaces={useWorkspaces} useSessionStatus={useSessionStatus} runtime={runtime(options.locale)} />,
  )
}

describe("HomePage markup", () => {
  it("renders workspace grouping, progress, model and filters from real projection shapes", () => {
    const html = render(true)
    expect(html).toContain("主页")
    expect(html).toContain("Fix login")
    expect(html).toContain("Matter")
    expect(html).toContain("role=\"progressbar\"")
    expect(html).toContain("aria-valuenow=\"75\"")
    expect(html).toContain("deepseek-demo")
    expect(html).toContain("有阻塞任务")
    expect(html).toContain("打开会话 Fix login")
    expect(html).toContain("全部项目")
    expect(html).toContain("2 轮 7 步")
    expect(html).toContain("140 tok")
    expect(html).toContain("缓存命中 17%")
    expect(html).not.toContain("缓存读取")
    expect(html).toContain("dsw-icon-gauge-outline-regular")
    expect(html).toContain("dsw-icon-database-outline-regular")
    expect(html).toContain("aria-label=\"展开时间线侧栏 Fix login\"")
    expect(html).toContain("data-cell=\"state\"")
    expect(html).toContain("data-cell=\"timeline-control\"")
    expect(html).toContain("data-cell=\"git\"")
    expect(html).toContain("data-icon=\"dsw-icon-pause-outline-regular\"")
    expect(html).toContain("data-right-rail-toggle")
    expect(html).toContain("aria-label=\"打开右侧栏\"")
    expect(html).toContain("aria-controls=\"_R_0_\"")
    expect(html).toContain("data-matter-right-rail-frame")
    expect(html).toContain("data-matter-right-rail=\"\"")
    expect(html).toContain("选择一个会话")
    expect(html).toContain("hidden=\"\"")
    expect(html).not.toContain("计划与最近报告")
    expect(html).toContain("role=\"list\"")
    expect(html).toContain("role=\"listitem\"")
    expect(html).not.toContain("<ul")
  })

  it("omits Timeline-only filter and progressbar when no timeline exists", () => {
    const html = render(false)
    expect(html).not.toContain("role=\"progressbar\"")
    expect(html).not.toContain("有阻塞任务")
    expect(html).not.toContain("aria-valuenow")
  })

  it("uses the locale for the recent relative-time label", () => {
    expect(render(false)).toContain("刚刚")
    const en = render(false, { locale: "en" })
    expect(en).toContain("<time class=\"_time_")
    expect(en).toContain(">now</time>")
    expect(en).not.toContain("刚刚")
  })

  it("distinguishes no workspaces from workspaces with no sessions", () => {
    const noWorkspaces = render(false, { emptySessions: true, emptyWorkspaces: true })
    expect(noWorkspaces).toContain("还没有工作区")
    expect(noWorkspaces).not.toContain("暂无会话")
    const noSessions = render(false, { emptySessions: true })
    expect(noSessions).toContain("暂无会话")
    expect(noSessions).toContain("在左侧栏新建会话")
    expect(noSessions).not.toContain("还没有工作区")
  })
})
