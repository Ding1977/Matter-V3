// @vitest-environment jsdom
import { act, createElement, useState } from "react"
import type { ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { HomePage } from "../src/client/HomePage.tsx"
import type { HomeRuntime } from "../src/client/runtime.ts"
import type { SessionListStateView, WorkspaceSnapshotView } from "../src/client/types.ts"

; (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

interface MenuTargetRecord {
  readonly kind: string
  readonly value: Record<string, string>
}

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

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: Error) => void } {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

function runtime(overrides: Partial<HomeRuntime> = {}): HomeRuntime {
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
    subscribeForgeChangeRequests: () => () => {},
    getOptionalServiceRevision: () => 0,
    subscribeOptionalServices: subscribe,
    startWorktreeCheck: () => () => {},
    ...overrides,
  }
}

function state(): { sessions: SessionListStateView; workspaces: WorkspaceSnapshotView } {
  const sessions: SessionListStateView = {
    ids: ["s1", "s2"], phase: "ready",
    byId: {
      s1: { id: "s1", title: "Fix login", displayTitle: "Fix login", updatedAt: 20, running: false, blank: false, projectionValues: {} },
      s2: { id: "s2", title: "Write docs", displayTitle: "Write docs", updatedAt: 10, running: false, blank: false, projectionValues: {} },
    },
    projectionsBySession: {
      s1: { state: "ready", values: {} }, s2: { state: "ready", values: {} },
    },
  }
  const workspaces: WorkspaceSnapshotView = {
    items: [{ workspaceId: "w1", title: "Matter", path: "/tmp/matter", sessionIds: ["s1", "s2"] }],
    archivedSessionIds: [], pinnedSessionIds: [], phase: "ready",
  }
  return { sessions, workspaces }
}

function renderHome(options: {
  readonly runtime?: HomeRuntime
  readonly menuTargets?: MenuTargetRecord[]
  readonly factoryCalls?: { name: string; props?: Record<string, unknown> }[]
  readonly sessions?: SessionListStateView
  readonly workspaces?: WorkspaceSnapshotView
  readonly useSessionAccess?: (sessionId: string, action: string) => boolean
} = {}): void {
  const stateData = state()
  const sessions = options.sessions ?? stateData.sessions
  const workspaces = options.workspaces ?? stateData.workspaces
  const useSessions: any = (selector: any) => selector(sessions)
  const useWorkspaces: any = (selector: any) => selector(workspaces)
  const useSessionStatus: any = (selector: any) => selector(new Map())
  const useContextMenu = () => ({
    getTriggerProps: (target: any, _handlers?: any, _opener?: string) => {
      if (target !== undefined) options.menuTargets?.push(target)
      return {
        tabIndex: 0,
        onContextMenu: (event: any) => {
          event.preventDefault()
        },
      }
    },
  })
  const renderFactorySlot = (name: string, props?: Readonly<Record<string, unknown>>): ReactNode => {
    options.factoryCalls?.push({ name, ...(props === undefined ? {} : { props: props as Record<string, unknown> }) })
    if (name === "contextMenu.button") {
      const target = props?.target as MenuTargetRecord | undefined
      return createElement("button", {
        type: "button",
        "data-test-menu-button": target?.kind ?? "unknown",
        "data-test-target-id": target?.kind === "session"
          ? (target.value as Record<string, string>).sessionId
          : (target?.value as Record<string, string> | undefined)?.workspaceId,
      })
    }
    if (name === "directory.browser") return createElement("div", { "data-test-directory-browser": "" })
    return null
  }
  root.render(
    <HomePage
      useSessions={useSessions}
      useWorkspaces={useWorkspaces}
      useSessionStatus={useSessionStatus}
      runtime={options.runtime ?? runtime()}
      useContextMenu={useContextMenu}
      renderFactorySlot={renderFactorySlot}
      useSessionAccess={options.useSessionAccess}
    />,
  )
}

function buttonWithText(text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.trim() === text)
  if (found === undefined) throw new Error(`Missing button ${text}`)
  return found
}

function cardFor(title: string): HTMLElement {
  const titleButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.trim() === title)
  const card = titleButton?.closest<HTMLElement>("[role=listitem]")
  if (card === null || card === undefined) throw new Error(`Missing card ${title}`)
  return card
}

async function setInput(input: HTMLInputElement, value: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
  await act(async () => {
    setter?.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

describe("HomePage native menus and workspace flow", () => {
  it("binds the native session context menu target and renders its menu button", async () => {
    const targets: MenuTargetRecord[] = []
    const factoryCalls: { name: string; props?: Record<string, unknown> }[] = []
    await act(async () => { renderHome({ menuTargets: targets, factoryCalls }) })
    const card = cardFor("Fix login")
    expect(card.tabIndex).toBe(0)
    const sessionMenu = [...container.querySelectorAll<HTMLButtonElement>("button[data-test-menu-button='session']")]
      .find(button => button.dataset.testTargetId === "s1")
    expect(sessionMenu).toBeDefined()
    const call = factoryCalls.find(entry => entry.name === "contextMenu.button" && (entry.props?.target as any)?.value?.sessionId === "s1")
    expect(call?.props).toMatchObject({
      target: { kind: "session", value: { sessionId: "s1", displayTitle: "Fix login" } },
      size: "row",
    })
    await act(async () => {
      card.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }))
    })
    expect(targets).toContainEqual({ kind: "session", value: { sessionId: "s1", displayTitle: "Fix login" } })
  })

  it("binds workspace rows to the native workspace menu and keeps the filter click", async () => {
    const targets: MenuTargetRecord[] = []
    const factoryCalls: { name: string; props?: Record<string, unknown> }[] = []
    await act(async () => { renderHome({ menuTargets: targets, factoryCalls }) })
    const workspaceButton = [...container.querySelectorAll<HTMLButtonElement>("button")]
      .find(button => button.textContent?.trim().startsWith("Matter"))
    expect(workspaceButton).toBeDefined()
    const menuButton = [...container.querySelectorAll<HTMLButtonElement>("button[data-test-menu-button='workspace']")]
      .find(button => button.dataset.testTargetId === "w1")
    expect(menuButton).toBeDefined()
    // The count lives in the trailing slot outside the filter button, beside
    // the ghost menu trigger that reveals on hover/focus over that slot.
    const row = workspaceButton!.closest<HTMLElement>("[class*='projectRow']")!
    const trailing = row.querySelector<HTMLElement>("[class*='projectTrailing']")!
    expect(workspaceButton!.textContent?.trim()).toBe("Matter")
    expect(trailing.textContent).toContain("2")
    expect(trailing.contains(workspaceButton!)).toBe(false)
    expect(trailing.querySelector("[class*='projectCount']")?.textContent).toBe("2")
    expect(trailing.querySelector("[class*='projectMenu']")?.contains(menuButton!)).toBe(true)
    // The all-projects row has a count but no workspace menu trigger.
    const allRow = [...container.querySelectorAll<HTMLElement>("[class*='projectRow']")]
      .find(candidate => candidate.textContent?.includes("全部项目"))!
    expect(allRow.querySelector("[class*='projectCount']")?.textContent).toBe("2")
    expect(allRow.querySelector("[class*='projectMenu']")).toBeNull()
    expect(factoryCalls.some(entry => entry.name === "contextMenu.button"
      && (entry.props?.target as any)?.kind === "workspace"
      && (entry.props?.target as any)?.value?.workspaceId === "w1")).toBe(true)
    await act(async () => {
      workspaceButton!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }))
    })
    expect(targets).toContainEqual({
      kind: "workspace", value: { workspaceId: "w1", path: "/tmp/matter", displayTitle: "Matter" },
    })
  })

  it("adds a workspace through the adaptive directory factory and opens the blank session", async () => {
    const createWorkspace = vi.fn(async (path: string) => ({ workspaceId: `created:${path}` }))
    const startSession = vi.fn()
    const factoryCalls: { name: string; props?: Record<string, unknown> }[] = []
    await act(async () => {
      renderHome({ runtime: runtime({ createWorkspace, startSession }), factoryCalls })
    })
    const addButton = container.querySelector<HTMLButtonElement>("button[aria-label='添加工作区']")
    expect(addButton).not.toBeNull()
    await act(async () => { addButton!.click() })
    const dirCall = factoryCalls.filter(entry => entry.name === "directory.browser").at(-1)
    expect(dirCall?.props).toMatchObject({ open: true, busy: false })
    const owner = dirCall!.props as {
      onPicked: (path: string) => void
      onError: (message: string) => void
    }
    await act(async () => {
      owner.onPicked("/tmp/new-project")
      await Promise.resolve()
    })
    expect(createWorkspace).toHaveBeenCalledWith("/tmp/new-project")
    expect(startSession).toHaveBeenCalledWith("created:/tmp/new-project")
    expect(container.querySelector("[data-test-directory-browser]")).toBeNull()
  })

  it("shows a workspace creation failure and retries the directory flow", async () => {
    const pending = deferred<{ workspaceId: string }>()
    const createWorkspace = vi.fn(() => pending.promise)
    const factoryCalls: { name: string; props?: Record<string, unknown> }[] = []
    await act(async () => {
      renderHome({ runtime: runtime({ createWorkspace }), factoryCalls })
    })
    await act(async () => { container.querySelector<HTMLButtonElement>("button[aria-label='添加工作区']")!.click() })
    const dirCall = factoryCalls.filter(entry => entry.name === "directory.browser").at(-1)
    const owner = dirCall!.props as { onPicked: (path: string) => void }
    await act(async () => {
      owner.onPicked("/tmp/jobs")
      pending.reject(new Error("folder picker failed"))
      await Promise.resolve()
    })
    const alert = container.querySelector("[role=alert]")
    expect(alert?.textContent).toContain("folder picker failed")
    await act(async () => { buttonWithText("重试").click() })
    expect(factoryCalls.filter(entry => entry.name === "directory.browser").length).toBeGreaterThanOrEqual(2)
  })
})

describe("HomePage archived view and quick actions", () => {
  it("switches archived visibility through the view options menu and persists the choice", async () => {
    window.localStorage.clear()
    const sessions: SessionListStateView = {
      ids: ["s1", "s2"], phase: "ready",
      byId: {
        s1: { id: "s1", title: "Active", displayTitle: "Active", updatedAt: 20, running: false, blank: false, projectionValues: {} },
        s2: { id: "s2", title: "Archived", displayTitle: "Archived", updatedAt: 10, running: false, blank: false, projectionValues: {} },
      },
      projectionsBySession: {
        s1: { state: "ready", values: {} }, s2: { state: "ready", values: {} },
      },
    }
    const workspaces: WorkspaceSnapshotView = {
      items: [{ workspaceId: "w1", title: "Matter", path: "/tmp/matter", sessionIds: ["s1", "s2"] }],
      archivedSessionIds: ["s2"], pinnedSessionIds: [], phase: "ready",
    }
    await act(async () => { renderHome({ sessions, workspaces, useSessionAccess: () => true }) })
    expect(container.textContent).not.toContain("Archived")
    const viewButton = container.querySelector<HTMLButtonElement>("button[aria-label='视图选项']")!
    await act(async () => { viewButton.click() })
    expect(container.querySelector("[role=menu]")).not.toBeNull()
    const showOption = [...container.querySelectorAll<HTMLButtonElement>("[role=menuitemradio]")]
      .find(button => button.textContent?.trim() === "显示全部")!
    await act(async () => { showOption.click() })
    expect(container.textContent).toContain("Archived")
    const archivedCard = [...container.querySelectorAll<HTMLElement>("[role=listitem]")]
      .find(card => card.textContent?.includes("Archived"))
    expect(archivedCard?.dataset.archived).toBe("true")
    expect(archivedCard?.querySelector<HTMLButtonElement>("button[aria-label='打开会话 Archived']")?.disabled).toBe(true)
    expect(window.localStorage.getItem("matter.home.archived.v1")).toBe("show")
    await act(async () => { container.querySelector<HTMLButtonElement>("button[aria-label='视图选项']")!.click() })
    const onlyOption = [...container.querySelectorAll<HTMLButtonElement>("[role=menuitemradio]")]
      .find(button => button.textContent?.trim() === "仅已归档")!
    await act(async () => { onlyOption.click() })
    expect(container.textContent).toContain("Archived")
    expect(container.textContent).not.toContain("Active")
    expect(window.localStorage.getItem("matter.home.archived.v1")).toBe("only")
  })

  it("lets archived search results unarchive while keeping the result row unopenable", async () => {
    window.localStorage.setItem("matter.home.archived.v1", "show")
    const unarchiveSession = vi.fn(async () => {})
    const openSession = vi.fn()
    const { sessions, workspaces } = state()
    const archivedSessions: SessionListStateView = {
      ...sessions,
      byId: {
        ...sessions.byId,
        s2: { ...sessions.byId.s2!, title: "Old login", displayTitle: "Old login", updatedAt: 10 },
      },
    }
    const archivedWorkspaces: WorkspaceSnapshotView = { ...workspaces, archivedSessionIds: ["s2"] }
    await act(async () => {
      renderHome({
        runtime: runtime({ unarchiveSession, openSession }),
        sessions: archivedSessions,
        workspaces: archivedWorkspaces,
        useSessionAccess: () => true,
      })
    })
    await act(async () => { container.querySelector<HTMLButtonElement>("button[aria-label='搜索会话']")!.click() })
    const input = container.querySelector<HTMLInputElement>("input[aria-label='搜索会话']")!
    await setInput(input, "Old login")
    expect(container.textContent).toContain("Old login")
    const searchButtons = [...container.querySelectorAll<HTMLButtonElement>("button")]
    expect(searchButtons.find(button => button.textContent?.trim() === "取消归档")).toBeDefined()
    const disabledResult = searchButtons.find(button => button.textContent?.includes("Old login"))
    expect(disabledResult?.disabled).toBe(true)
    await act(async () => { searchButtons.find(button => button.textContent?.trim() === "取消归档")!.click() })
    expect(unarchiveSession).toHaveBeenCalledWith("s2")
    expect(openSession).not.toHaveBeenCalled()
    window.localStorage.clear()
  })

  it("calls the session access hook unconditionally when archived search results change state", async () => {
    window.localStorage.setItem("matter.home.archived.v1", "show")
    const base = state()
    let archivedSessionIds: readonly string[] = ["s2"]
    const sessions: SessionListStateView = {
      ...base.sessions,
      byId: {
        ...base.sessions.byId,
        s2: { ...base.sessions.byId.s2!, title: "Old login", displayTitle: "Old login" },
      },
    }
    const useSessions: any = (selector: any) => selector(sessions)
    const useWorkspaces: any = (selector: any) => selector({ ...base.workspaces, archivedSessionIds })
    const useSessionStatus: any = (selector: any) => selector(new Map())
    // Mirrors DSH's keyed Session access hook: it uses React state internally,
    // so a conditional call changes SearchResultRow's hook order on rerender.
    const useSessionAccess = (_sessionId: string, _action: string): boolean => {
      useState(0)
      return true
    }
    const render = (): void => {
      root.render(
        <HomePage
          useSessions={useSessions}
          useWorkspaces={useWorkspaces}
          useSessionStatus={useSessionStatus}
          runtime={runtime()}
          useSessionAccess={useSessionAccess}
        />,
      )
    }
    try {
      await act(async () => { render() })
      await act(async () => { container.querySelector<HTMLButtonElement>("button[aria-label='搜索会话']")!.click() })
      const input = container.querySelector<HTMLInputElement>("input[aria-label='搜索会话']")!
      await setInput(input, "login")
      expect(container.textContent).toContain("Old login")
      archivedSessionIds = []
      await act(async () => { render() })
      expect(container.textContent).toContain("Old login")
      expect([...container.querySelectorAll<HTMLButtonElement>("button")]
        .some(button => button.textContent?.trim() === "取消归档")).toBe(false)
    } finally {
      window.localStorage.clear()
    }
  })

  it("pins directly and asks to stop running work before archiving", async () => {
    const pinSession = vi.fn(async () => {})
    const archiveSession = vi.fn<HomeRuntime["archiveSession"]>()
      .mockResolvedValueOnce({ ok: false, kind: "active", activity: [
        { kind: "turn" }, { kind: "subagent", items: [{ id: "c1", label: "review" }] },
      ] })
      .mockResolvedValueOnce({ ok: true })
    await act(async () => {
      renderHome({ runtime: runtime({ pinSession, archiveSession }), useSessionAccess: () => true })
    })
    const pinButton = container.querySelector<HTMLButtonElement>("button[aria-label='置顶会话']")!
    await act(async () => { pinButton.click() })
    expect(pinSession).toHaveBeenCalledWith("s1")
    const archiveButton = container.querySelector<HTMLButtonElement>("button[aria-label='归档会话']")!
    await act(async () => { archiveButton.click(); await Promise.resolve() })
    const dialog = container.querySelector("[role=alertdialog]")
    expect(dialog?.textContent).toContain("当前轮次")
    expect(dialog?.textContent).toContain("子智能体: review")
    const confirm = [...container.querySelectorAll<HTMLButtonElement>("[role=alertdialog] button")]
      .find(button => button.textContent?.trim() === "停止并归档")!
    await act(async () => { confirm.click(); await Promise.resolve() })
    expect(archiveSession).toHaveBeenNthCalledWith(1, "s1")
    expect(archiveSession).toHaveBeenNthCalledWith(2, "s1", { stopActivity: true })
    expect(container.querySelector("[role=alertdialog]")).toBeNull()
  })

  it("renders the unified worktree/change-request signal and a hover card with the Forge section", async () => {
    vi.useFakeTimers()
    const { sessions, workspaces } = state()
    const rich: SessionListStateView = {
      ...sessions,
      byId: {
        ...sessions.byId,
        s1: {
          ...sessions.byId.s1!,
          cwd: "/Users/me/project",
          projectionValues: {
            forgeWorktree: { path: "/Users/me/project/.worktree", branch: "dsh-demo", from: "main", baseCommit: "abcdef1234", repositoryRoot: "/Users/me/project" },
            forgeChangeRequests: [{ url: "https://example.test/7" }],
          },
        },
      },
    }
    const runtimeOverrides: Partial<HomeRuntime> = {
      getHomePath: () => "/Users/me",
      subscribeForgeChangeRequests: (listener) => {
        listener(new Map([["https://example.test/7", {
          url: "https://example.test/7", number: 7, title: "Fix hover", state: "open", draft: false,
          checksRollup: "success", reviewDecision: "none", mergeability: "mergeable",
        }]]))
        return () => {}
      },
    }
    await act(async () => { renderHome({ sessions: rich, workspaces, runtime: runtime(runtimeOverrides) }) })
    const card = cardFor("Fix login")
    const git = card.querySelector<HTMLElement>("[data-cell='git']")
    expect(git?.querySelector("[role=img][aria-label*='工作树 dsh-demo']")).not.toBeNull()
    expect(git?.querySelector("[role=img][aria-label='开放 · 检查通过']")).not.toBeNull()
    expect(card.querySelector("[class*='forgeBadge']")).toBeNull()
    expect(card.querySelector("[class*='trailingIcons']")).toBeNull()
    await act(async () => {
      card.dispatchEvent(new Event("pointerover", { bubbles: true }))
      await vi.advanceTimersByTimeAsync(800)
    })
    const tooltip = card.querySelector("[role=tooltip]")
    expect(tooltip?.textContent).toContain("~/project")
    expect(tooltip?.textContent).toContain("工作树 · 基于 main")
    expect(tooltip?.textContent).toContain("#7 Fix hover")
    expect(tooltip?.textContent).toContain("检查通过")
    await act(async () => { card.dispatchEvent(new Event("pointerout", { bubbles: true })) })
    expect(card.querySelector("[role=tooltip]")).toBeNull()
  })
})

describe("HomePage session search", () => {
  it("debounces content search, shows local and merged results, and opens the selected session", async () => {
    vi.useFakeTimers()
    const searchSessions = vi.fn(async () => ({
      items: [{ sessionId: "s2", snippet: "documentation match" }],
      hasMore: false,
    }))
    const openSession = vi.fn()
    await act(async () => {
      renderHome({ runtime: runtime({ searchSessions, openSession }) })
    })
    await act(async () => { container.querySelector<HTMLButtonElement>("button[aria-label='搜索会话']")!.click() })
    const input = container.querySelector<HTMLInputElement>("input[aria-label='搜索会话']")
    expect(input).not.toBeNull()
    await setInput(input!, "login")
    expect(container.textContent).toContain("Fix login")
    expect(searchSessions).not.toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    expect(searchSessions).toHaveBeenCalledWith("login", expect.any(AbortSignal), "exclude")
    expect(container.textContent).toContain("documentation match")
    const resultButtons = [...container.querySelectorAll<HTMLButtonElement>("button")]
      .filter(button => button.textContent?.includes("Write docs"))
    expect(resultButtons.length).toBeGreaterThan(0)
    await act(async () => { resultButtons[0]!.click() })
    expect(openSession).toHaveBeenCalledWith("s2")
    expect(container.querySelector("input[aria-label='搜索会话']")).toBeNull()
  })

  it("clears search on Escape and keeps local metadata matches when content search fails", async () => {
    vi.useFakeTimers()
    const searchSessions = vi.fn(async () => { throw new Error("offline") })
    await act(async () => {
      renderHome({ runtime: runtime({ searchSessions }) })
    })
    await act(async () => { container.querySelector<HTMLButtonElement>("button[aria-label='搜索会话']")!.click() })
    const input = container.querySelector<HTMLInputElement>("input[aria-label='搜索会话']")!
    await setInput(input, "docs")
    await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    expect(container.textContent).toContain("Write docs")
    expect(container.querySelector("[role=status]")?.textContent ?? "").not.toContain("搜索")
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    })
    expect(container.querySelector("input[aria-label='搜索会话']")).toBeNull()
    expect(container.textContent).toContain("Fix login")
  })

  it("shows the no-match state and has-more hint for bounded results", async () => {
    vi.useFakeTimers()
    const searchSessions = vi.fn(async () => ({ items: [], hasMore: false }))
    await act(async () => {
      renderHome({ runtime: runtime({ searchSessions }), })
    })
    await act(async () => { container.querySelector<HTMLButtonElement>("button[aria-label='搜索会话']")!.click() })
    const input = container.querySelector<HTMLInputElement>("input[aria-label='搜索会话']")!
    await setInput(input, "nothing matches")
    await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    expect(container.textContent).toContain("没有匹配的会话")
    expect(container.textContent).not.toContain("最多显示")
  })
})
