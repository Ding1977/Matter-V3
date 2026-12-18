// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { HomePage } from "../src/client/HomePage.tsx"
import type { HomeRuntime } from "../src/client/runtime.ts"
import type { SessionListStateView, WorkspaceSnapshotView } from "../src/client/types.ts"

; (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
let refreshList: ReturnType<typeof vi.fn<HomeRuntime["refreshList"]>>
let warn: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  refreshList = vi.fn<HomeRuntime["refreshList"]>()
  warn = vi.spyOn(console, "warn").mockImplementation(() => {})
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  container.remove()
  warn.mockRestore()
})

function deferred(): { promise: Promise<void>; resolve: () => void; reject: (error: Error) => void } {
  let resolve: () => void = () => {}
  let reject: (error: Error) => void = () => {}
  const promise = new Promise<void>((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

function runtime(): HomeRuntime {
  const localeSnapshot = { active: "zh", revision: 0 }
  const shortcuts: never[] = []
  const jobs = { rows: {} }
  const subscribe = (): (() => void) => () => {}
  return {
    getLocaleSnapshot: () => localeSnapshot,
    subscribeLocale: subscribe,
    getShortcuts: () => shortcuts,
    subscribeShortcuts: subscribe,
    searchResultLimit: 20,
    refreshProjections: async () => {},
    refreshList,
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
    subscribeForgeChangeRequests: () => () => {},
    startWorktreeCheck: () => () => {},
  }
}

function renderHome(): void {
  const sessions: SessionListStateView = {
    ids: ["s1"], phase: "ready",
    byId: {
      s1: {
        id: "s1", displayTitle: "Fix login", updatedAt: Date.now(), running: false, blank: false,
        projectionValues: {},
      },
    },
    projectionsBySession: { s1: { state: "ready", values: {} } },
  }
  const workspaces: WorkspaceSnapshotView = {
    items: [{ workspaceId: "w1", title: "Matter", path: "/tmp/matter", sessionIds: ["s1"] }],
    archivedSessionIds: [], pinnedSessionIds: [], phase: "ready",
  }
  const useSessions: any = (selector: any) => selector(sessions)
  const useWorkspaces: any = (selector: any) => selector(workspaces)
  const useSessionStatus: any = (selector: any) => selector(new Map())
  root.render(
    <HomePage
      useSessions={useSessions}
      useWorkspaces={useWorkspaces}
      useSessionStatus={useSessionStatus}
      runtime={runtime()}
    />,
  )
}

function buttonWithText(text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.trim() === text)
  if (found === undefined) throw new Error(`Missing button ${text}`)
  return found
}

describe("HomePage refresh feedback", () => {
  it("shows pending, prevents overlap, exposes retry on failure, and clears after a successful retry", async () => {
    const first = deferred()
    refreshList.mockReturnValueOnce(first.promise)
    await act(async () => { renderHome() })

    const refresh = buttonWithText("刷新")
    await act(async () => { refresh.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    const pending = buttonWithText("刷新中…")
    expect(pending.disabled).toBe(true)
    expect(pending.getAttribute("aria-busy")).toBe("true")
    expect(refreshList).toHaveBeenCalledTimes(1)

    // A second click before settlement is a no-op, even if delivered directly.
    await act(async () => { pending.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    expect(refreshList).toHaveBeenCalledTimes(1)

    await act(async () => { first.reject(new Error("offline")); await Promise.resolve() })
    expect(buttonWithText("刷新").disabled).toBe(false)
    const alert = container.querySelector("[role=alert]")
    expect(alert?.textContent).toContain("刷新失败")
    expect(warn).toHaveBeenCalledWith("[ui-workspace-hub] session list refresh failed:", expect.any(Error))

    const second = deferred()
    refreshList.mockReturnValueOnce(second.promise)
    const retry = [...container.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.trim() === "重试")
    if (retry === undefined) throw new Error("Missing retry button")
    await act(async () => { retry.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    expect(refreshList).toHaveBeenCalledTimes(2)
    expect(container.querySelector("[role=alert]")).toBeNull()
    expect(buttonWithText("刷新中…").disabled).toBe(true)

    await act(async () => { second.resolve(); await Promise.resolve() })
    expect(buttonWithText("刷新").disabled).toBe(false)
    expect(container.querySelector("[role=alert]")).toBeNull()
  })
})
