// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { HomePage } from "../src/client/HomePage.tsx"
import {
  createRuntime, type ForgePanelRemoteLike, type HomeRuntime, type JobsClientLike,
} from "../src/client/runtime.ts"
import type {
  ChangeRequestStateView, JobsSnapshotLike, SessionListStateView, WorkspaceSnapshotView,
} from "../src/client/types.ts"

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
})

interface InjectRegistration {
  readonly services: readonly string[]
  readonly callback: (scope: any) => void
}

function createClientContext(): { ctx: any; registrations: InjectRegistration[] } {
  const localeSnapshot = { active: "zh", revision: 0 }
  const shortcuts: never[] = []
  const registrations: InjectRegistration[] = []
  const ctx: any = {
    inject: (services: readonly string[], callback: (scope: any) => void) => {
      registrations.push({ services: [...services], callback })
    },
    locale: { getSnapshot: () => localeSnapshot, subscribe: () => () => {} },
    shortcuts: { catalog: { getSnapshot: () => shortcuts, subscribe: () => () => {} } },
    sessions: {
      searchResultLimit: 20,
      refresh: async () => {},
      refreshProjections: async () => {},
      search: async () => ({ ok: true, value: { items: [], hasMore: false } }),
    },
    uiWorkspace: {
      openSession: () => {},
      startSession: () => {},
      pinSession: async () => {},
      unpinSession: async () => {},
      archiveSession: async () => {},
      unarchiveSession: async () => {},
    },
    workspaces: { create: async (input: { path: string }) => ({ workspaceId: input.path }) },
    remote: {},
  }
  return { ctx, registrations }
}

function registrationFor(registrations: readonly InjectRegistration[], name: string): InjectRegistration {
  const found = registrations.find(item => item.services.length === 1 && item.services[0] === name)
  if (found === undefined) throw new Error(`Missing inject registration for ${name}`)
  return found
}

function mountInjected(registration: InjectRegistration, scope: Record<string, unknown>): () => void {
  const disposers: (() => void)[] = []
  registration.callback({
    ...scope,
    effect: (factory: () => unknown) => {
      const disposer = factory()
      if (typeof disposer === "function") disposers.push(disposer as () => void)
      return () => {}
    },
  })
  return () => {
    for (const disposer of disposers.splice(0)) disposer()
  }
}

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 4; index += 1) await Promise.resolve()
}

function sessionState(projectionValues: Record<string, unknown> = {}): SessionListStateView {
  return {
    ids: ["s1"],
    phase: "ready",
    byId: {
      s1: {
        id: "s1", displayTitle: "Fix login", updatedAt: 20, running: false, blank: false, projectionValues,
      },
    },
    projectionsBySession: { s1: { state: "ready", values: {} } },
  }
}

const workspaces: WorkspaceSnapshotView = {
  items: [{ workspaceId: "w1", title: "Matter", path: "/tmp/matter", sessionIds: ["s1"] }],
  archivedSessionIds: [], pinnedSessionIds: [], phase: "ready",
}

function renderHome(runtime: HomeRuntime, sessions: SessionListStateView): void {
  const useSessions: any = (selector: any) => selector(sessions)
  const useWorkspaces: any = (selector: any) => selector(workspaces)
  const useSessionStatus: any = (selector: any) => selector(new Map())
  root.render(
    <HomePage
      useSessions={useSessions}
      useWorkspaces={useWorkspaces}
      useSessionStatus={useSessionStatus}
      runtime={runtime}
    />,
  )
}

function createJobsService() {
  let snapshot: JobsSnapshotLike = { rows: {} }
  const listeners = new Set<() => void>()
  const subscribe = vi.fn((listener: () => void) => {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  })
  const activeWatchers = new Map<string, number>()
  const watchRows = vi.fn((sessionId: string) => {
    activeWatchers.set(sessionId, (activeWatchers.get(sessionId) ?? 0) + 1)
    let released = false
    return () => {
      if (released) return
      released = true
      const remaining = (activeWatchers.get(sessionId) ?? 1) - 1
      if (remaining <= 0) activeWatchers.delete(sessionId)
      else activeWatchers.set(sessionId, remaining)
    }
  })
  const service: JobsClientLike = { state: { getSnapshot: () => snapshot, subscribe }, watchRows }
  return {
    service,
    listeners,
    subscribe,
    watchRows,
    activeWatchers,
    emit(next: JobsSnapshotLike): void {
      snapshot = next
      for (const listener of [...listeners]) listener()
    },
  }
}

type ChangeFrame = {
  readonly type: "baseline" | "changed"
  readonly states: readonly ChangeRequestStateView[]
}

function createForgeService(baseline: readonly ChangeRequestStateView[]) {
  const signals: AbortSignal[] = []
  const queue: ChangeFrame[] = []
  let wake: (() => void) | undefined
  let activeStreams = 0
  const panel: ForgePanelRemoteLike = {
    follow: async function* () {},
    changeRequestStates: (signal) => {
      signals.push(signal)
      return (async function* () {
        activeStreams += 1
        try {
          let first = true
          while (!signal.aborted) {
            const frame: ChangeFrame | undefined = first
              ? { type: "baseline", states: baseline }
              : queue.shift()
            first = false
            if (frame !== undefined) {
              yield frame
              continue
            }
            await new Promise<void>((resolve) => {
              wake = resolve
              signal.addEventListener("abort", () => resolve(), { once: true })
            })
            wake = undefined
          }
        } finally {
          activeStreams -= 1
        }
      })()
    },
  }
  return {
    panel,
    signals,
    get activeStreams(): number { return activeStreams },
    push(states: readonly ChangeRequestStateView[]): void {
      queue.push({ type: "changed", states })
      wake?.()
    },
  }
}

describe("HomePage optional services", () => {
  it("attaches jobs after mount, renders its rows, and releases subscriptions on unload", async () => {
    const client = createClientContext()
    const runtime = createRuntime(client.ctx)
    await act(async () => { renderHome(runtime, sessionState()) })
    expect(container.textContent).not.toContain("后台任务")

    const jobs = createJobsService()
    let detach: (() => void) | undefined
    await act(async () => { detach = mountInjected(registrationFor(client.registrations, "jobs"), { jobs: jobs.service }) })
    expect(jobs.subscribe).toHaveBeenCalledTimes(1)
    expect(jobs.listeners.size).toBe(1)
    expect(jobs.watchRows).toHaveBeenCalledWith("s1")
    expect(jobs.activeWatchers.get("s1")).toBe(1)

    await act(async () => {
      jobs.emit({ rows: { s1: [{ id: "j1", label: "Build", status: "running", progress: "2/5" }] } })
    })
    expect(container.querySelector("[data-activity='background-jobs']")?.textContent).toBe("后台任务 1/1")

    await act(async () => {
      jobs.emit({ rows: { s1: [
        { id: "j1", label: "Build", status: "running", progress: "2/5" },
        { id: "j2", label: "Test", status: "running" },
      ] } })
    })
    expect(container.querySelector("[data-activity='background-jobs']")?.textContent).toBe("后台任务 2/2")

    await act(async () => { detach?.() })
    await act(async () => { await flushMicrotasks() })
    expect(jobs.listeners.size).toBe(0)
    expect(jobs.activeWatchers.size).toBe(0)
    expect(container.textContent).not.toContain("后台任务")

    await act(async () => {
      jobs.emit({ rows: { s1: [{ id: "j3", label: "Late", status: "running" }] } })
    })
    expect(container.textContent).not.toContain("后台任务")
  })

  it("subscribes to Forge change requests arriving after mount and ignores updates after unload", async () => {
    const client = createClientContext()
    const runtime = createRuntime(client.ctx)
    const url = "https://example.test/7"
    const sessions = sessionState({ forgeChangeRequests: [{ url }] })
    await act(async () => { renderHome(runtime, sessions) })
    expect(container.textContent).toContain("变更请求待检查 1")
    expect(container.textContent).not.toContain("开放 1")

    const forge = createForgeService([{
      url, number: 7, title: "Fix login", state: "open", draft: false, checksRollup: "success",
    }])
    let detach: (() => void) | undefined
    await act(async () => {
      detach = mountInjected(registrationFor(client.registrations, "remote.forgePanel"), { remote: { forgePanel: forge.panel } })
    })
    await act(async () => { await flushMicrotasks() })
    expect(forge.signals).toHaveLength(1)
    expect(forge.signals[0]!.aborted).toBe(false)
    expect(forge.activeStreams).toBe(1)
    expect(container.textContent).toContain("开放 1")
    expect(container.textContent).not.toContain("变更请求待检查 1")
    expect(container.querySelector("[data-cell='git'] [role=img]")?.getAttribute("aria-label")).toBe("开放 · 检查通过")

    await act(async () => {
      forge.push([{ url, number: 7, title: "Fix login", state: "open", draft: false, checksRollup: "failure" }])
      await flushMicrotasks()
    })
    expect(container.querySelector("[data-cell='git'] [role=img]")?.getAttribute("aria-label")).toBe("需处理 · 检查失败")

    await act(async () => { detach?.() })
    await act(async () => { await flushMicrotasks() })
    expect(forge.signals[0]!.aborted).toBe(true)
    expect(forge.activeStreams).toBe(0)
    expect(container.textContent).toContain("变更请求待检查 1")
    expect(container.textContent).not.toContain("开放 1")
    expect(container.querySelector("[data-cell='git'] [role=img]")?.getAttribute("aria-label")).toBe("待检查")

    await act(async () => {
      forge.push([{ url, number: 7, title: "Fix login", state: "open", draft: false, checksRollup: "success" }])
      await flushMicrotasks()
    })
    expect(forge.activeStreams).toBe(0)
    expect(container.textContent).toContain("变更请求待检查 1")
    expect(container.textContent).not.toContain("开放 1")

    const replacement = createForgeService([{
      url, number: 7, title: "Fix login", state: "open", draft: false, checksRollup: "success",
    }])
    let detachReplacement: (() => void) | undefined
    await act(async () => {
      detachReplacement = mountInjected(
        registrationFor(client.registrations, "remote.forgePanel"),
        { remote: { forgePanel: replacement.panel } },
      )
    })
    await act(async () => { await flushMicrotasks() })
    expect(replacement.activeStreams).toBe(1)
    expect(container.textContent).toContain("开放 1")
    await act(async () => { detachReplacement?.() })
    await act(async () => { await flushMicrotasks() })
    expect(replacement.activeStreams).toBe(0)
  })

  it("degrades gracefully when ctx.inject is unavailable", () => {
    const client = createClientContext()
    delete client.ctx.inject
    const runtime = createRuntime(client.ctx)
    expect(runtime.getJobsSnapshot()).toEqual({ rows: {} })
    expect(runtime.getOptionalServiceRevision()).toBe(0)
    const stopJobs = runtime.subscribeJobs(() => {})
    stopJobs()
    const stopRows = runtime.watchJobRows("s1")
    stopRows()
    const states = vi.fn()
    const stopForge = runtime.subscribeForgeChangeRequests(states)
    expect(states).toHaveBeenCalledTimes(1)
    expect(states.mock.calls[0]![0]).toEqual(new Map())
    stopForge()
  })
})
