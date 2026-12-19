import assert from "node:assert/strict"
import { test } from "node:test"
import {
  activeViewOf,
  addCopiedView,
  boardColumns,
  defaultViewsState,
  emptyFilter,
  filterIssues,
  groupIssues,
  listRows,
  normalizeViewsState,
  removeView,
  renameView,
  sortIssues,
  withView,
  type IssueViewConfig,
} from "../gui-src/domain/issue-view.ts"
import type { IssueDto, IssueDetailDto, IssueEditorDto, IssueReferencesDto } from "../gui-src/types.ts"
import { RpcMatterSource, rpcOutputOf } from "../gui-src/source.ts"
import { MatterError } from "../gui-src/errors.ts"

function issue(id: string, patch: Partial<IssueDto> = {}): IssueDto {
  return {
    id,
    workspaceId: "w",
    title: `Title ${id}`,
    status: "todo",
    issueType: "task",
    areas: [],
    labels: [],
    rev: 1,
    contentRev: 1,
    createdAt: 10,
    updatedAt: 20,
    ...patch,
  }
}

const baseView: IssueViewConfig = {
  id: "default",
  name: null,
  mode: "list",
  groupBy: "status",
  sortBy: "updated",
  showCompleted: true,
  compact: false,
  filters: emptyFilter(),
}

test("filters apply status, priority, type, query and completed visibility", () => {
  const items = [
    issue("ISS-1", { title: "Login page bug", status: "todo", priority: "p1", issueType: "bug", labels: ["auth"] }),
    issue("ISS-2", { title: "Export docs", status: "done", priority: "p2", issueType: "feature" }),
    issue("ISS-3", { title: "Cleanup", status: "canceled", priority: "p3" }),
    issue("ISS-4", { title: "Auth review", status: "in_progress", priority: "p0", assignees: ["dylan"] }),
    issue("ISS-5", { title: "Trashed", deletedAt: 5 }),
  ]
  assert.equal(filterIssues(items, baseView).length, 4)
  assert.deepEqual(filterIssues(items, { ...baseView, showCompleted: false }).map(item => item.id), ["ISS-1", "ISS-4"])
  assert.deepEqual(filterIssues(items, { ...baseView, filters: { ...emptyFilter(), statuses: ["todo", "in_progress"] } }).map(item => item.id), ["ISS-1", "ISS-4"])
  assert.deepEqual(filterIssues(items, { ...baseView, filters: { ...emptyFilter(), priorities: ["p0", "p1"] } }).map(item => item.id), ["ISS-1", "ISS-4"])
  assert.deepEqual(filterIssues(items, { ...baseView, filters: { ...emptyFilter(), types: ["feature"] } }).map(item => item.id), ["ISS-2"])
  assert.deepEqual(filterIssues(items, { ...baseView, filters: { ...emptyFilter(), query: "auth" } }).map(item => item.id), ["ISS-1", "ISS-4"])
  assert.deepEqual(filterIssues(items, { ...baseView, filters: { ...emptyFilter(), query: "Dylan" } }).map(item => item.id), ["ISS-4"])
})

test("groups and sorts keep vocabulary order and stable ties", () => {
  const items = [
    issue("ISS-1", { status: "todo", priority: "p2", updatedAt: 30, title: "B" }),
    issue("ISS-2", { status: "in_progress", priority: "p0", updatedAt: 20, title: "A" }),
    issue("ISS-3", { status: "todo", priority: "p1", updatedAt: 10, title: "A" }),
  ]
  assert.deepEqual(groupIssues(items, "status").map(group => group.key), ["todo", "in_progress"])
  assert.deepEqual(sortIssues(items, "priority").map(item => item.id), ["ISS-2", "ISS-3", "ISS-1"])
  assert.deepEqual(sortIssues(items, "updated").map(item => item.id), ["ISS-1", "ISS-2", "ISS-3"])
  assert.deepEqual(groupIssues(items, "none").map(group => group.key), ["all"])
  const grouped = groupIssues(items, "assignee")
  assert.deepEqual(grouped.map(group => group.key), [""])
  const assigned = groupIssues([issue("ISS-4", { assignees: ["zoe"] }), issue("ISS-5", { assignees: ["amy"] }), issue("ISS-6")], "assignee")
  assert.deepEqual(assigned.map(group => group.key), ["amy", "zoe", ""])
})

test("list rows flatten groups and respect collapse state", () => {
  const view: IssueViewConfig = { ...baseView, filters: { ...emptyFilter() } }
  const rows = listRows([issue("ISS-1", { status: "todo" }), issue("ISS-2", { status: "in_progress" })], view, {})
  assert.deepEqual(rows.map(row => (row.kind === "group" ? row.key : row.issue.id)), ["status:todo", "ISS-1", "status:in_progress", "ISS-2"])
  const collapsed = listRows([issue("ISS-1", { status: "todo" })], view, { "status:todo": true })
  assert.deepEqual(collapsed.map(row => (row.kind === "group" ? row.key : row.issue.id)), ["status:todo"])
  const none = listRows([issue("ISS-1")], { ...view, groupBy: "none", sortBy: "title" }, {})
  assert.deepEqual(none.map(row => row.kind), ["issue"])
})

test("board columns hold the five active statuses and the closed bucket", () => {
  const items = [
    issue("ISS-1", { status: "todo" }),
    issue("ISS-2", { status: "done" }),
    issue("ISS-3", { status: "canceled" }),
    issue("ISS-4", { status: "duplicate" }),
  ]
  const columns = boardColumns(items, baseView)
  assert.deepEqual(columns.map(column => column.key), ["backlog", "todo", "in_progress", "in_review", "done", "closed"])
  assert.deepEqual(columns.at(-1)?.issues.map(item => item.id), ["ISS-3", "ISS-4"])
  const noClosed = boardColumns(items, { ...baseView, showCompleted: false })
  assert.deepEqual(noClosed.map(column => column.key), ["backlog", "todo", "in_progress", "in_review", "done"])
})

test("saved views normalize, copy, rename and never lose the default view", () => {
  const defaults = defaultViewsState()
  assert.equal(activeViewOf(defaults).id, "default")
  assert.deepEqual(normalizeViewsState(null), defaults)
  assert.deepEqual(normalizeViewsState({ views: [{ bogus: true }] }), defaults)
  const restored = normalizeViewsState({
    views: [
      { id: "default", name: null, mode: "board", groupBy: "assignee", sortBy: "title", showCompleted: false, compact: true, filters: { statuses: ["todo", "bogus"], priorities: ["p1"], types: ["bug"], query: "x" } },
      { id: "second", name: "Sprint", mode: "list", groupBy: "none", sortBy: "created", showCompleted: true, compact: false, filters: {} },
    ],
    activeId: "second",
  })
  assert.equal(restored.activeId, "second")
  assert.deepEqual(restored.views[0]?.filters.statuses, ["todo"])
  assert.equal(restored.views[0]?.mode, "board")
  assert.equal(restored.views[0]?.compact, true)

  const copied = addCopiedView(defaults, "v2", "Mine")
  assert.equal(copied.views.length, 2)
  assert.equal(copied.activeId, "v2")
  const renamed = renameView(copied, "v2", "Renamed")
  assert.equal(activeViewOf(renamed).name, "Renamed")
  assert.equal(renameView(copied, "v2", "   ").views.find(view => view.id === "v2")?.name, "Mine")
  const removed = removeView(copied, "v2")
  assert.equal(removed.views.length, 1)
  assert.equal(removed.activeId, "default")
  assert.equal(removeView(removed, "default"), removed)
  assert.equal(withView(defaults, { ...baseView, mode: "board" }).views[0]?.mode, "board")
})

test("RPC source unwraps output shapes, forwards inputs and maps failures", async () => {
  const calls: Array<{ rpcId: string; method: string; input: unknown }> = []
  const server = {
    RpcAsync: async (rpcId: string, method: string, input?: unknown) => {
      calls.push({ rpcId, method, input })
      if (rpcId === "matterIssues" && method === "list") {
        return { ok: true, status: 200, json: { output: { ok: true, value: [issue("ISS-1")] } } }
      }
      if (rpcId === "matterIssues" && method === "get") {
        return { ok: true, status: 200, json: { data: { output: { ok: true, value: { issue: issue("ISS-1"), assignees: [], links: [] } } } } }
      }
      if (rpcId === "matterIssues" && method === "update") {
        return {
          ok: true,
          status: 200,
          json: { output: { ok: false, error: { code: "issue/conflict", message: "stale", details: { issueId: "ISS-1", rev: 3 } } } },
        }
      }
      if (rpcId === "matterSystem" && method === "test") {
        return { ok: false, status: 401, json: { output: { ok: false, error: { code: "matter/unauthorized", message: "bad" } } }, error: "unauthorized" }
      }
      if (rpcId === "matterEvents" && method === "poll") {
        throw new Error("network down")
      }
      return { ok: true, status: 200, json: { output: { ok: true, value: { documents: [] } } } }
    },
  }
  const source = new RpcMatterSource(server)
  assert.deepEqual((await source.issuesList()).map(item => item.id), ["ISS-1"])
  assert.deepEqual(calls[0], { rpcId: "matterIssues", method: "list", input: {} })
  const detail: IssueDetailDto = await source.issuesGet("ISS-1")
  assert.equal(detail.issue.id, "ISS-1")
  assert.deepEqual(calls[1], { rpcId: "matterIssues", method: "get", input: { issueId: "ISS-1" } })
  await assert.rejects(
    () => source.issuesUpdate({ issueId: "ISS-1", baseRev: 2, patch: { title: "x" } }),
    (error: unknown) => error instanceof MatterError && error.code === "issue/conflict",
  )
  await assert.rejects(
    () => source.systemTest(),
    (error: unknown) => error instanceof MatterError && error.code === "matter/unauthorized",
  )
  await assert.rejects(
    () => source.eventsPoll(7, 50),
    (error: unknown) => error instanceof MatterError && error.code === "matter/rpc-unavailable",
  )
  assert.deepEqual(calls.at(-1), { rpcId: "matterEvents", method: "poll", input: { since: 7, limit: 50 } })
  assert.equal(rpcOutputOf({ output: { ok: true } }) !== undefined, true)
  assert.equal(rpcOutputOf({ data: { output: { ok: true } } }) !== undefined, true)
})

test("RPC source treats non-envelope output and missing output as invalid responses", async () => {
  const source = new RpcMatterSource({
    RpcAsync: async () => ({ ok: true, status: 200, json: { output: { weird: true } } }),
  })
  await assert.rejects(
    () => source.issuesList(),
    (error: unknown) => error instanceof MatterError && error.code === "matter/invalid-response",
  )
  const getSource = new RpcMatterSource({
    RpcAsync: async () => ({ ok: true, status: 200, json: {} }),
  })
  await assert.rejects(
    () => getSource.issueReferences("ISS-1"),
    (error: unknown) => error instanceof MatterError && error.code === "matter/invalid-response",
  )
})

test("RPC source forwards document, project and reference calls", async () => {
  const calls: Array<[string, string, unknown]> = []
  const source = new RpcMatterSource({
    RpcAsync: async (rpcId, method, input) => {
      calls.push([rpcId, method, input])
      if (method === "issueReferences") {
        const value: IssueReferencesDto = { status: "unavailable" }
        return { ok: true, status: 200, json: { output: { ok: true, value } } }
      }
      if (method === "getForEditor") {
        const value: IssueEditorDto = { id: "ISS-1", md: "# body", blocksJson: "[]", contentRev: 2 }
        return { ok: true, status: 200, json: { output: { ok: true, value } } }
      }
      return { ok: true, status: 200, json: { output: { ok: true, value: [] } } }
    },
  })
  assert.equal((await source.issueReferences("ISS-1")).status, "unavailable")
  assert.equal((await source.issuesGetForEditor("ISS-1")).contentRev, 2)
  await source.documentsList()
  assert.deepEqual(calls.map(([rpcId, method]) => `${rpcId}/${method}`), [
    "matterReferences/issueReferences",
    "matterIssues/getForEditor",
    "matterDocuments/list",
  ])
  assert.deepEqual(calls[0]?.[2], { issueId: "ISS-1" })
})
