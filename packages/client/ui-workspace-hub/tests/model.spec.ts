import { describe, expect, it } from "vitest"
import {
  buildHomeModel, filterGroups, formatCacheHitPercent, formatCompactNumber, homeSearchEntries, measureTimeline,
  mergeHomeSearchResults, searchHomeCandidates, summarizeTimeline, summarizeWorktreeCheck,
} from "../src/client/model.ts"
import type {
  ChangeRequestStateView, SessionListStateView, SessionStatusMap, SessionSummaryView, TimelineTask, TimelineTree,
  TimelineViewLike, WorkspaceSnapshotView,
} from "../src/client/types.ts"

function session(id: string, patch: Partial<SessionSummaryView> = {}): SessionSummaryView {
  return { id, displayTitle: id, updatedAt: 10, running: false, blank: false, ...patch }
}

function workspace(id: string, sessionIds: string[], title = id): WorkspaceSnapshotView["items"][number] {
  return { workspaceId: id, title, path: `/tmp/${id}`, sessionIds }
}

describe("Home read model", () => {
  it("keeps a done leaf's done share and reports every leaf breakdown", () => {
    const tasks: TimelineTask[] = [
      { id: "done", parent: null, title: "Done", status: "done", done: [1, 1], timeShare: 1, updatedAt: 1 },
      { id: "active", parent: null, title: "Active", status: "active", done: [1, 4], timeShare: 1, updatedAt: 2 },
      { id: "blocked", parent: null, title: "Blocked", status: "blocked", done: [0, 1], timeShare: 1, updatedAt: 3 },
      { id: "pending", parent: null, title: "Pending", status: "pending", done: [0, 1], timeShare: 1, updatedAt: 4 },
    ]
    const measured = measureTimeline(tasks)
    expect(measured.get("done")).toEqual({
      progress: 1,
      status: "done",
      parts: {
        done: { fraction: 1, leaves: 1 },
        active: { fraction: 0, leaves: 0 },
        pending: { fraction: 0, leaves: 0 },
        blocked: { fraction: 0, leaves: 0 },
      },
    })
    expect(measured.get("active")).toEqual({
      progress: 0.25,
      status: "active",
      parts: {
        done: { fraction: 0.25, leaves: 0 },
        active: { fraction: 0.75, leaves: 1 },
        pending: { fraction: 0, leaves: 0 },
        blocked: { fraction: 0, leaves: 0 },
      },
    })
    expect(measured.get("blocked")).toEqual({
      progress: 0,
      status: "blocked",
      parts: {
        done: { fraction: 0, leaves: 0 },
        active: { fraction: 0, leaves: 0 },
        pending: { fraction: 0, leaves: 0 },
        blocked: { fraction: 1, leaves: 1 },
      },
    })
    expect(measured.get("pending")).toEqual({
      progress: 0,
      status: "pending",
      parts: {
        done: { fraction: 0, leaves: 0 },
        active: { fraction: 0, leaves: 0 },
        pending: { fraction: 1, leaves: 1 },
        blocked: { fraction: 0, leaves: 0 },
      },
    })
  })

  it("measures a weighted task tree including blocked leaves", () => {
    const tree: TimelineTree = {
      id: "t",
      title: "Ship it",
      tasks: [
        { id: "a", parent: null, title: "Done", status: "done", done: [1, 1], timeShare: 1, updatedAt: 1 },
        { id: "b", parent: null, title: "Doing", status: "active", done: [1, 4], timeShare: 1, updatedAt: 2 },
        { id: "c", parent: null, title: "Blocked", status: "blocked", done: [0, 1], timeShare: 1, note: "need input", updatedAt: 3 },
      ],
    }
    const measured = measureTimeline(tree.tasks).get(null)
    expect(measured?.progress).toBeCloseTo((1 + 0.25 + 0) / 3, 5)
    expect(measured?.parts.done.leaves).toBe(1)
    expect(measured?.parts.blocked.leaves).toBe(1)
    expect(measured?.status).toBe("active")
  })

  it("summarizes only the active tree and recent activity report", () => {
    const view: TimelineViewLike = {
      trees: [
        { id: "a", title: "Old", tasks: [] },
        {
          id: "b", title: "Current", tasks: [
            { id: "1", parent: null, title: "Write code", status: "active", done: [0, 1], timeShare: 1, updatedAt: 20 },
          ],
        },
      ],
      activeTreeId: "b",
      reports: [
        { id: "r1", createdAt: 10, source: "model", summary: { progress: ["halfway"] } },
        { id: "r2", createdAt: 30, source: "model", summary: { progress: ["almost there"] } },
      ],
    }
    const result = summarizeTimeline(view)
    expect(result?.treeId).toBe("b")
    expect(result?.treeCount).toBe(2)
    expect(result?.activeTask?.title).toBe("Write code")
    expect(result?.recentReport?.progress).toBe("almost there")
  })

  it("does not invent a percentage without an active tree", () => {
    const view: TimelineViewLike = { trees: [{ id: "a", title: "A", tasks: [] }], activeTreeId: null, reports: [] }
    expect(summarizeTimeline(view)).toBeNull()
  })

  it("groups user sessions, skips private rows and dedupes worktree paths", () => {
    const byId: Record<string, SessionSummaryView> = {
      s1: session("s1", { displayTitle: "First", updatedAt: 10, projectionValues: {
        forgeWorktree: { path: "/repo/.worktrees/a", branch: "wt-a", from: "main", baseCommit: "abc", repositoryRoot: "/repo" },
      } }),
      s2: session("s2", { displayTitle: "Second", updatedAt: 100 }),
      s3: session("s3", { displayTitle: "Sub", origin: "subagent", updatedAt: 200 }),
      s4: session("s4", { displayTitle: "Third", updatedAt: 50, projectionValues: {
        forgeWorktree: { path: "/repo/.worktrees/a", branch: "wt-a", from: "main", baseCommit: "abc", repositoryRoot: "/repo" },
      } }),
    }
    const sessionState: SessionListStateView = {
      ids: ["s1", "s2", "s3", "s4"], byId, phase: "ready", projectionsBySession: {},
    }
    const workspaceSnapshot: WorkspaceSnapshotView = {
      items: [{ ...workspace("w1", ["s1", "s2", "s3", "s4"]), path: "/repo" }],
      archivedSessionIds: [], pinnedSessionIds: ["s4"], phase: "ready",
    }
    const statuses: SessionStatusMap = new Map([
      ["s2", { running: true }],
      ["s4", { pendingInteraction: { kind: "approval" } }],
    ])
    const model = buildHomeModel({ sessionState, workspaceSnapshot, statuses, crStates: new Map(), jobsRows: {} })
    expect(model.groups).toHaveLength(1)
    expect(model.groups[0]?.sessions.map(item => item.id)).toEqual(["s4", "s2", "s1"])
    expect(model.groups[0]?.sessions.find(item => item.id === "s2")?.status.kind).toBe("running")
    expect(model.groups[0]?.sessions.find(item => item.id === "s4")?.status.waitingKind).toBe("approval")
    expect(model.groups[0]?.worktreeCount).toBe(1)
    expect(model.header.runningCount).toBe(1)
    expect(model.header.waitingCount).toBe(1)
    expect(model.header.worktreeCount).toBe(1)
  })

  it("keeps zero token buckets and a next model selection", () => {
    const sessionState: SessionListStateView = {
      ids: ["s1"], byId: { s1: session("s1", { projectionValues: {} }) }, phase: "ready",
      projectionsBySession: { s1: { state: "ready", values: {
        tokenUsage: { uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
        modelSelection: { lastUsed: null, next: { provider: "p", model: "m" } },
      } } },
    }
    const workspaceSnapshot: WorkspaceSnapshotView = {
      items: [workspace("w1", ["s1"])], archivedSessionIds: [], pinnedSessionIds: [], phase: "ready",
    }
    const home = buildHomeModel({
      sessionState, workspaceSnapshot, statuses: new Map(), crStates: new Map(), jobsRows: {},
    })
    const row = home.groups[0]?.sessions[0]
    expect(row?.token).toEqual({
      uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
      inputTotal: 0, cacheObserved: false, cacheHitPercent: null,
    })
    expect(row?.model?.lastUsed).toBeNull()
    expect(row?.model?.next?.model).toBe("m")
  })

  it("filters by change request attention without changing header totals", () => {
    const sessions = {
      s1: session("s1", { projectionValues: { forgeChangeRequests: [{ url: "https://example.test/1" }] } }),
      s2: session("s2", { projectionValues: {} }),
    }
    const sessionState: SessionListStateView = {
      ids: ["s1", "s2"], byId: sessions, phase: "ready", projectionsBySession: {},
    }
    const workspaceSnapshot: WorkspaceSnapshotView = {
      items: [workspace("w", ["s1", "s2"])], archivedSessionIds: [], pinnedSessionIds: [], phase: "ready",
    }
    const crStates: ReadonlyMap<string, ChangeRequestStateView> = new Map([["https://example.test/1", {
      url: "https://example.test/1", number: 1, title: "Fix", state: "open", draft: false,
      checksRollup: "failure", reviewDecision: "none", mergeability: "mergeable",
    }]])
    const model = buildHomeModel({
      sessionState, workspaceSnapshot, statuses: new Map(), crStates, jobsRows: {},
    })
    expect(model.header.attentionChangeRequestCount).toBe(1)
    const filtered = filterGroups(model.groups, "attention")
    expect(filtered[0]?.sessions.map(item => item.id)).toEqual(["s1"])
    expect(model.header.sessionCount).toBe(2)
  })

  it("finds ranked local metadata matches and merges content hits", () => {
    const sessions = {
      s1: session("s1", { title: "Login flow", displayTitle: "Login flow", updatedAt: 20 }),
      s2: session("s2", { title: "Refactor", displayTitle: "Refactor", updatedAt: 100 }),
      s3: session("s3", { title: "Untitled", displayTitle: "Untitled", updatedAt: 5 }),
      blank: session("blank", { title: "Blank", displayTitle: "Blank", blank: true, updatedAt: 1 }),
    }
    const workspaceSnapshot: WorkspaceSnapshotView = {
      items: [workspace("w1", ["s1", "s2", "s3", "blank"], "Matter Login")],
      archivedSessionIds: [], pinnedSessionIds: [], phase: "ready",
    }
    const sessionState: SessionListStateView = {
      ids: ["s1", "s2", "s3", "blank"], byId: sessions, phase: "ready", projectionsBySession: {},
    }
    const model = buildHomeModel({
      sessionState, workspaceSnapshot, statuses: new Map(), crStates: new Map(), jobsRows: {},
    })
    const entries = homeSearchEntries(model.groups)
    expect(entries.map(entry => entry.session.id)).not.toContain("blank")
    // Title prefix beats workspace word-start; workspace matches include siblings.
    expect(searchHomeCandidates(entries, "login").map(item => item.session.id)).toEqual(["s1", "s2", "s3"])
    expect(searchHomeCandidates(entries, "refactor").map(item => item.session.id)).toEqual(["s2"])
    expect(searchHomeCandidates(entries, "matter").map(item => item.session.id)).toEqual(["s2", "s1", "s3"])
    expect(searchHomeCandidates(entries, "s25").map(item => item.session.id)).toEqual([])
    const ranked = searchHomeCandidates(entries, "login")
    const merged = mergeHomeSearchResults(ranked, entries, {
      items: [
        { sessionId: "s1", snippet: "login body" },
        { sessionId: "s2", snippet: "refactor body" },
        { sessionId: "unknown", snippet: "ignored" },
      ],
      hasMore: false,
    }, 20)
    expect(merged.items.map(item => [item.session.id, item.snippet])).toEqual([
      ["s1", "login body"], ["s2", "refactor body"], ["s3", undefined],
    ])
    expect(mergeHomeSearchResults(ranked, entries, { items: [], hasMore: false }, 1)).toMatchObject({
      items: [{ session: { id: "s1" } }],
      hasMore: true,
    })
    expect(mergeHomeSearchResults(ranked, entries, {
      items: [{ sessionId: "s2", snippet: "refactor body" }], hasMore: true,
    }, 1).hasMore).toBe(true)
  })

  it("shows archived sessions only through the archived visibility filter", () => {
    const byId: Record<string, SessionSummaryView> = {
      s1: session("s1", { displayTitle: "Active", updatedAt: 20 }),
      s2: session("s2", { displayTitle: "Archived", updatedAt: 10 }),
    }
    const sessionState: SessionListStateView = {
      ids: ["s1", "s2"], byId, phase: "ready", projectionsBySession: {},
    }
    const workspaceSnapshot: WorkspaceSnapshotView = {
      items: [workspace("w1", ["s1", "s2"]), workspace("w2", ["s2"])],
      archivedSessionIds: ["s2"], pinnedSessionIds: ["s2"], phase: "ready",
    }
    const base = { sessionState, workspaceSnapshot, statuses: new Map(), crStates: new Map(), jobsRows: {} }
    const hidden = buildHomeModel(base)
    expect(hidden.groups.map(group => group.sessions.map(item => item.id))).toEqual([["s1"], []])
    const shown = buildHomeModel({ ...base, archivedFilter: "show" })
    expect(shown.groups[0]?.sessions.map(item => [item.id, item.archived === true, item.pinned])).toEqual([
      ["s1", false, false], ["s2", true, false],
    ])
    const only = buildHomeModel({ ...base, archivedFilter: "only" })
    expect(only.groups).toHaveLength(1)
    expect(only.groups[0]?.id).toBe("w1")
    expect(only.groups[0]?.sessions.map(item => [item.id, item.archived === true])).toEqual([["s2", true]])
  })

  it("formats token counts compactly", () => {
    expect(formatCompactNumber(999)).toBe("999")
    expect(formatCompactNumber(1500)).toBe("1.5K")
    expect(formatCompactNumber(2_500_000)).toBe("2.5M")
  })

  it("uses the official cache-hit percentage without rounding a partial hit to 100", () => {
    expect(formatCacheHitPercent(0, 0)).toBeNull()
    expect(formatCacheHitPercent(10, 10)).toBe("100")
    expect(formatCacheHitPercent(20, 140)).toBe("14")
    expect(formatCacheHitPercent(9, 10)).not.toBe("100")
  })

  it("keeps ungrouped sessions visible when there are no registered workspaces", () => {
    const state: SessionListStateView = {
      ids: ["s1"], byId: { s1: session("s1", { displayTitle: "Loose" }) }, phase: "ready", projectionsBySession: {},
    }
    const workspaceSnapshot: WorkspaceSnapshotView = {
      items: [], archivedSessionIds: [], pinnedSessionIds: [], phase: "ready",
    }
    const model = buildHomeModel({ sessionState: state, workspaceSnapshot, statuses: new Map(), crStates: new Map(), jobsRows: {} })
    expect(model.header.workspaceCount).toBe(0)
    expect(model.header.sessionCount).toBe(1)
    expect(model.groups[0]?.workspace).toBe(false)
    expect(model.groups[0]?.sessions[0]?.title).toBe("Loose")
  })

  it("reports active subagents and background jobs separately from the plan", () => {
    const parent = session("parent", {
      projectionValues: {
        subagentCatalog: [{ id: "child", label: "review", mode: "continuable" }],
      },
    })
    const child = session("child", {
      projectionValues: { subagentTiming: { lastTurnCompleted: true } },
    })
    const state: SessionListStateView = {
      ids: ["parent", "child"], byId: { parent, child }, phase: "ready", projectionsBySession: {},
    }
    const workspaceSnapshot: WorkspaceSnapshotView = {
      items: [workspace("w", ["parent"])], archivedSessionIds: [], pinnedSessionIds: [], phase: "ready",
    }
    const statuses: SessionStatusMap = new Map([["child", { running: false }]])
    const model = buildHomeModel({
      sessionState: state, workspaceSnapshot, statuses, crStates: new Map(),
      jobsRows: { parent: [
        { id: "job-1", label: "build", status: "running", progress: "2/5" },
        { id: "job-2", label: "old", status: "completed" },
      ] },
    })
    const activities = model.groups[0]?.sessions[0]?.activities ?? []
    expect(activities.find(item => item.id === "background-jobs")).toMatchObject({ total: 2, active: 1 })
    expect(activities.find(item => item.id === "subagents")).toMatchObject({
      total: 1, active: 0, items: [{ key: "child", title: "review", status: "completed" }],
    })
  })

  it("ignores nonexistent Forge untracked and omitted fields", () => {
    const raw: unknown = {
      checkout: { state: "ready", checkout: { branch: "dsh-demo", linked: true } },
      local: {
        base: "main", omitted: 2,
        files: [
          { additions: 4, deletions: 1, untracked: false },
          { additions: 0, deletions: 0, untracked: true },
        ],
      },
      worktree: { missing: null, restoration: null, creation: null, failure: null },
    }
    const check = summarizeWorktreeCheck(raw)
    expect(check).toMatchObject({
      state: "ready", checkout: "ready", checkoutBranch: "dsh-demo",
      fileCount: 2, additions: 4, deletions: 1, base: "main",
    })
    expect(check).not.toHaveProperty("untracked")
    expect(check).not.toHaveProperty("omitted")
    const missing = summarizeWorktreeCheck({
      checkout: { state: "ready", checkout: { branch: "dsh-demo" } },
      worktree: { missing: { branchExists: true }, restoration: null },
    })
    expect(missing).toMatchObject({ state: "ready", missing: true })
    const failed = summarizeWorktreeCheck({ checkout: { state: "failed", message: "git unavailable" } })
    expect(failed).toMatchObject({ state: "error", checkout: "failed", message: "git unavailable" })
  })
})
