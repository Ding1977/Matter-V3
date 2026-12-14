import { describe, expect, it } from "vitest"
import type { MatterClient } from "@matter/client-data/client"
import { createClientIssueSource, createMatterSource } from "../src/client/source.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import type { IssueDetailDto, IssueDto } from "../src/client/contract/index.ts"

const ISSUE: IssueDto = {
  id: "ISS-18",
  workspaceId: "default",
  title: "工单看板按状态分栏",
  status: "in_progress",
  issueType: "feature",
  priority: "p1",
  projectId: "PRJ-1",
  areas: [],
  labels: [],
  rev: 1,
  contentRev: 1,
  createdAt: 1,
  updatedAt: 1,
}

const DETAIL: IssueDetailDto = {
  issue: ISSUE,
  assignees: ["owner"],
  links: [{ documentId: "DOC-3", role: "deliverable" }],
}

/** A recording cache stub with only the two members the page source uses. */
function sourceWithFallback() {
  const calls: { method: string; args?: Readonly<Record<string, unknown>>; options?: unknown }[] = []
  const writes: { method: string; args?: Readonly<Record<string, unknown>> }[] = []
  const dependencies: { method: string; args?: Readonly<Record<string, unknown>>; entity: string }[] = []
  const client = {
    read: (method: string, args?: Readonly<Record<string, unknown>>, options?: unknown) => {
      calls.push(options === undefined ? { method, args } : { method, args, options })
      if (method === "matterIssues/list") return Promise.resolve([ISSUE])
      if (method === "matterIssues/get") return Promise.resolve({ ...DETAIL, issue: { ...ISSUE, id: String(args?.issueId) } })
      if (method === "matterIssues/getForEditor") return Promise.resolve({ id: "ISS-18", md: "# 正文", blocksJson: "[]", contentRev: 7 })
      if (method === "matterProjects/list") return Promise.resolve([{ id: "PRJ-1", title: "Matter V3", extra: true }])
      if (method === "matterDocuments/list") return Promise.resolve([{ id: "DOC-3", title: "工单看板与列表", extra: true }])
      return Promise.reject({ code: "gateway/bad-request", message: `unexpected ${method}` })
    },
    write: (method: string, args?: Readonly<Record<string, unknown>>) => {
      writes.push(args === undefined ? { method } : { method, args })
      if (method === "matterIssues/create") return Promise.resolve({ ...ISSUE, id: "ISS-22" })
      if (method === "matterIssues/update") return Promise.resolve({ ...ISSUE, title: "新标题", rev: 2 })
      if (method === "matterIssues/updateContent") return Promise.resolve({ ...ISSUE, md: "# 新正文", contentRev: 8 })
      if (method === "matterIssues/setStatus") return Promise.resolve({ ...ISSUE, status: "in_progress", rev: 5 })
      if (method === "matterIssues/linkDocument") return Promise.resolve(undefined)
      if (method === "matterIssues/unlinkDocument") return Promise.resolve(true)
      return Promise.reject({ code: "gateway/bad-request", message: `unexpected ${method}` })
    },
    depend: (method: string, args: Readonly<Record<string, unknown>> | undefined, entity: string) => {
      dependencies.push(args === undefined ? { method, entity } : { method, args, entity })
    },
  } as unknown as MatterClient
  return { client, calls, writes, dependencies, source: createClientIssueSource(client) }
}

describe("sample source", () => {
  it("lists sample items and reads one detail", async () => {
    const source = createSampleIssueSource()
    const list = await source.list()
    expect(list.length).toBeGreaterThan(0)
    expect(list.some((entry) => entry.id === "ISS-18")).toBe(true)
    const detail = await source.get("ISS-18")
    expect(detail.issue.id).toBe("ISS-18")
    expect(detail.assignees.length).toBeGreaterThan(0)
    expect(detail.links.length).toBeGreaterThan(0)
  })

  it("rejects a detail read for an unknown id", async () => {
    const source = createSampleIssueSource()
    await expect(source.get("ISS-missing")).rejects.toBeInstanceOf(Error)
  })
})

describe("client-data issue source", () => {
  it("reads list and detail through the shared client and declares entity dependencies", async () => {
    const { source, calls, dependencies } = sourceWithFallback()
    expect(await source.list()).toEqual([ISSUE])
    expect((await source.get("ISS-18")).issue.id).toBe("ISS-18")
    expect(calls.map((call) => call.method)).toEqual(["matterIssues/list", "matterIssues/get"])
    expect(calls[1]?.args).toEqual({ issueId: "ISS-18" })
    expect(dependencies).toContainEqual({ method: "matterIssues/list", entity: "issue:ISS-18" })
    expect(dependencies).toContainEqual({ method: "matterIssues/get", args: { issueId: "ISS-18" }, entity: "issue:ISS-18" })
  })

  it("forwards refreshes to the shared cache", async () => {
    const { source, calls } = sourceWithFallback()
    await source.list({ refresh: true })
    await source.get("ISS-18", { refresh: true })
    expect(calls).toContainEqual({ method: "matterIssues/list", args: undefined, options: { refresh: true } })
    expect(calls).toContainEqual({ method: "matterIssues/get", args: { issueId: "ISS-18" }, options: { refresh: true } })
  })

  it("resolves project and document names without leaking their extra fields", async () => {
    const { source } = sourceWithFallback()
    expect(await source.projects?.()).toEqual([{ id: "PRJ-1", title: "Matter V3" }])
    expect(await source.documents?.()).toEqual([{ id: "DOC-3", title: "工单看板与列表" }])
  })

  it("does not swallow a coded rejection from the shared client", async () => {
    const failure = Object.assign(new Error("no issue ISS-404"), { code: "issue/not-found" })
    const client = {
      read: () => Promise.reject(failure),
      depend: () => undefined,
    } as unknown as MatterClient
    const source = createClientIssueSource(client)
    await expect(source.get("ISS-404")).rejects.toBe(failure)
  })

  it("reads the editor body through the same cache", async () => {
    const { source, calls, dependencies } = sourceWithFallback()
    expect(await source.getForEditor?.("ISS-18")).toMatchObject({ md: "# 正文", contentRev: 7 })
    expect(calls).toContainEqual({ method: "matterIssues/getForEditor", args: { issueId: "ISS-18" } })
    expect(dependencies).toContainEqual({ method: "matterIssues/getForEditor", args: { issueId: "ISS-18" }, entity: "issue:ISS-18" })
  })

  it("sends create, field and content writes through the shared client", async () => {
    const { source, writes } = sourceWithFallback()
    const request = { requestId: "req-1", title: "新工单", issueType: "task" }
    expect((await source.create?.(request))?.id).toBe("ISS-22")
    await source.updateFields?.({ issueId: "ISS-18", baseRev: 3, patch: { title: "新标题" } })
    await source.updateContent?.({ issueId: "ISS-18", baseContentRev: 7, md: "# 新正文" })
    expect(writes).toEqual([
      { method: "matterIssues/create", args: { request } },
      { method: "matterIssues/update", args: { request: { issueId: "ISS-18", baseRev: 3, patch: { title: "新标题" } } } },
      { method: "matterIssues/updateContent", args: { request: { issueId: "ISS-18", baseContentRev: 7, md: "# 新正文" } } },
    ])
  })

  it("sends status and document-link writes through the shared client", async () => {
    const { source, writes } = sourceWithFallback()
    expect((await source.setStatus?.({ issueId: "ISS-18", baseRev: 4, status: "in_progress" }))?.status).toBe("in_progress")
    await expect(source.linkDocument?.({ issueId: "ISS-18", documentId: "DOC-3", role: "deliverable" })).resolves.toBeUndefined()
    await expect(source.unlinkDocument?.({ issueId: "ISS-18", documentId: "DOC-3", role: "deliverable" })).resolves.toBe(true)
    expect(writes).toEqual([
      { method: "matterIssues/setStatus", args: { request: { issueId: "ISS-18", baseRev: 4, status: "in_progress" } } },
      { method: "matterIssues/linkDocument", args: { request: { issueId: "ISS-18", documentId: "DOC-3", role: "deliverable" } } },
      { method: "matterIssues/unlinkDocument", args: { request: { issueId: "ISS-18", documentId: "DOC-3", role: "deliverable" } } },
    ])
  })
})

describe("createMatterSource", () => {
  it("returns the sample handle when there is no client data service", () => {
    const handle = createMatterSource({})
    expect(handle.kind).toBe("sample")
  })

  it("uses the shared data service when the Host provides it", async () => {
    const { client, calls } = sourceWithFallback()
    const handle = createMatterSource({ get: (name) => (name === "matterData" ? client : undefined) })
    expect(handle.kind).toBe("remote")
    await handle.source.list()
    expect(calls).toHaveLength(1)
  })
})
