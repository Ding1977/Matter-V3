// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { HomePage } from "../src/client/HomePage.tsx"
import type { HomeRuntime } from "../src/client/runtime.ts"
import type { SessionListStateView, WorkspaceSnapshotView } from "../src/client/types.ts"

; (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const FOCUS_KEY = "matter.workspaceHub.focusWorkspace"
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  window.localStorage.clear()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  window.localStorage.clear()
})

function runtime(): HomeRuntime {
  const subscribe = (): (() => void) => () => {}
  const localeSnapshot = { active: "zh", revision: 0 }
  const jobs = { rows: {} }
  const shortcuts: never[] = []
  return {
    getLocaleSnapshot: () => localeSnapshot,
    subscribeLocale: subscribe,
    getShortcuts: () => shortcuts,
    subscribeShortcuts: subscribe,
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
    getJobsSnapshot: () => jobs,
    subscribeJobs: subscribe,
    watchJobRows: () => () => {},
    subscribeForgeChangeRequests: subscribe,
    getOptionalServiceRevision: () => 0,
    subscribeOptionalServices: subscribe,
    startWorktreeCheck: () => () => {},
  }
}

describe("HomePage focus workspace hint", () => {
  it("opens scoped to the workspace requested by another panel and consumes the hint", async () => {
    window.localStorage.setItem(FOCUS_KEY, "w2")
    const sessions: SessionListStateView = {
      ids: ["s1", "s2"], phase: "ready",
      byId: {
        s1: { id: "s1", displayTitle: "First session", updatedAt: Date.now(), running: false, blank: false, projectionValues: {} },
        s2: { id: "s2", displayTitle: "Second session", updatedAt: Date.now(), running: false, blank: false, projectionValues: {} },
      },
      projectionsBySession: {
        s1: { state: "ready", values: {} },
        s2: { state: "ready", values: {} },
      },
    }
    const workspaces: WorkspaceSnapshotView = {
      items: [
        { workspaceId: "w1", title: "Workspace One", path: "/tmp/w1", sessionIds: ["s1"] },
        { workspaceId: "w2", title: "Workspace Two", path: "/tmp/w2", sessionIds: ["s2"] },
      ],
      archivedSessionIds: [], pinnedSessionIds: [], phase: "ready",
    }
    const useSessions: any = (selector: any) => selector(sessions)
    const useWorkspaces: any = (selector: any) => selector(workspaces)
    const useSessionStatus: any = (selector: any) => selector(new Map())
    await act(async () => {
      root.render(<HomePage useSessions={useSessions} useWorkspaces={useWorkspaces} useSessionStatus={useSessionStatus} runtime={runtime()} />)
    })
    const page = container.querySelector<HTMLElement>("[data-scope]")
    expect(page?.getAttribute("data-scope")).toBe("w2")
    expect(window.localStorage.getItem(FOCUS_KEY)).toBeNull()
    // The scoped list only shows sessions of the focused workspace.
    expect(container.textContent).toContain("Second session")
    expect(container.textContent).not.toContain("First session")
  })
})
