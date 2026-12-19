import { describe, expect, it } from "vitest"
import PROJECT_REMOTE from "@matter/project-controller/remote"
import REFERENCES_REMOTE from "@matter/references-controller/remote"
import REALTIME_REMOTE from "@matter/realtime-controller/remote"
import { createClientDataSource, createMatterSource, type MatterDocumentsNamespace, type MatterEventsNamespace, type MatterIssuesNamespace, type MatterProjectsNamespace, type MatterReferencesNamespace } from "../src/client/source.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import type { DocumentDto, IssueDetailDto, ProjectDto } from "../src/client/contract/index.ts"
import type { EventFrameDto } from "@matter/realtime-controller/types"

/** One Remote result wrapper matching the generated client. */
function ok<T>(value: T): { ok: true; value: T } {
  return { ok: true, value }
}

/** A namespace stub answering one list and one detail. */
function namespace(): MatterIssuesNamespace {
  const detail: IssueDetailDto = {
    issue: {
      id: "ISS-18",
      workspaceId: "default",
      title: "工单看板按状态分栏",
      status: "in_progress",
      issueType: "feature",
      priority: "p1",
      areas: [],
      labels: [],
      rev: 1,
      contentRev: 1,
      createdAt: 1,
      updatedAt: 1,
    },
    assignees: ["我"],
    links: [{ documentId: "DOC-3", role: "deliverable" }],
  }
  return {
    list: () => Promise.resolve(ok([detail.issue])),
    get: (issueId) => Promise.resolve(ok({ ...detail, issue: { ...detail.issue, id: issueId } })),
    getActivity: () => Promise.resolve(ok({ items: [] })),
    create: (request) => Promise.resolve(ok({ ...detail.issue, id: "ISS-99", title: request.title })),
    getForEditor: (issueId) => Promise.resolve(ok({ id: issueId, md: "正文", blocksJson: "[]", contentRev: 1 })),
    updateContent: (request) => Promise.resolve(ok({ ...detail.issue, md: request.md ?? detail.issue.md ?? "", contentRev: 2 })),
    update: () => Promise.resolve(ok({ ...detail.issue, rev: detail.issue.rev + 1 })),
    setStatus: (request) => Promise.resolve(ok({ ...detail.issue, status: request.status, rev: detail.issue.rev + 1 })),
    setAssignees: (request) => Promise.resolve(ok(request.memberIds)),
    linkDocument: () => Promise.resolve(ok(undefined)),
    unlinkDocument: () => Promise.resolve(ok(true)),
  }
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

  it("maps every source method onto named client-data calls", async () => {
    const calls: { method: string; args?: Readonly<Record<string, unknown>> }[] = []
    const data = {
      read: async <T>(method: string, args?: Readonly<Record<string, unknown>>): Promise<T> => {
        calls.push(args === undefined ? { method } : { method, args })
        if (method === "matterIssues/get") return { assignees: ["USR-2"], issue: { id: "ISS-1" }, links: [] } as T
        return [] as T
      },
      write: async <T>(method: string, args?: Readonly<Record<string, unknown>>): Promise<T> => {
        calls.push(args === undefined ? { method } : { method, args })
        return (method === "matterIssues/unlinkDocument" ? true : {}) as T
      },
    }
    const source = createClientDataSource(data)
    await source.get("ISS-1")
    await source.create({ requestId: "r1", title: "t", issueType: "task" })
    if (source.updateIssue === undefined || source.updateContent === undefined || source.setStatus === undefined
      || source.setAssignees === undefined || source.unlinkDocument === undefined || source.getIssueReferences === undefined
      || source.getIssueActivity === undefined) {
      throw new Error("client-data source is missing optional methods")
    }
    await source.updateIssue({ issueId: "ISS-1", baseRev: 1, patch: { title: "new" } })
    await source.updateContent({ issueId: "ISS-1", baseContentRev: 1, md: "body" })
    await source.setStatus({ issueId: "ISS-1", baseRev: 1, status: "in_progress" })
    await source.setAssignees({ issueId: "ISS-1", memberIds: ["USR-2"] })
    await source.unlinkDocument({ issueId: "ISS-1", documentId: "DOC-1", role: "reference" })
    await source.getIssueReferences("ISS-1")
    await source.getIssueActivity({ issueId: "ISS-1", limit: 8 })
    expect(calls).toEqual([
      { method: "matterIssues/get", args: { issueId: "ISS-1" } },
      { method: "matterIssues/create", args: { request: { requestId: "r1", title: "t", issueType: "task" } } },
      { method: "matterIssues/update", args: { request: { issueId: "ISS-1", baseRev: 1, patch: { title: "new" } } } },
      { method: "matterIssues/updateContent", args: { request: { issueId: "ISS-1", baseContentRev: 1, md: "body" } } },
      { method: "matterIssues/setStatus", args: { request: { issueId: "ISS-1", baseRev: 1, status: "in_progress" } } },
      { method: "matterIssues/setAssignees", args: { request: { issueId: "ISS-1", memberIds: ["USR-2"] } } },
      { method: "matterIssues/unlinkDocument", args: { request: { issueId: "ISS-1", documentId: "DOC-1", role: "reference" } } },
      { method: "matterReferences/issueReferences", args: { issueId: "ISS-1" } },
      { method: "matterIssues/getActivity", args: { request: { issueId: "ISS-1", limit: 8 } } },
    ])
  })

  it("creates a work item that appears in the list and detail reads", async () => {
    const source = createSampleIssueSource()
    const created = await source.create({ requestId: "req-1", title: "新建的工单", issueType: "task", priority: "p2", md: "正文" })
    expect(created).toMatchObject({ title: "新建的工单", status: "backlog", issueType: "task", priority: "p2", md: "正文" })
    expect((await source.list()).some((entry) => entry.id === created.id)).toBe(true)
    const detail = await source.get(created.id)
    expect(detail.issue.title).toBe("新建的工单")
    await expect(source.create({ requestId: "req-2", title: "  ", issueType: "task" })).rejects.toThrow(/title/)
  })

  it("reads editor blocks and writes body updates for sample items", async () => {
    const source = createSampleIssueSource()
    const editor = (await source.getForEditor?.("ISS-18"))!
    expect(editor.contentRev).toBe(1)
    const blocks = JSON.parse(editor.blocksJson) as unknown[]
    expect(blocks.length).toBeGreaterThan(0)
    blocks.push({ id: "added", rev: 1, type: "paragraph", inline: [{ type: "text", text: "补充说明" }] })
    const updated = (await source.updateContent?.({
      issueId: "ISS-18",
      baseContentRev: 1,
      blocksJson: JSON.stringify(blocks),
    }))!
    expect(updated.contentRev).toBe(2)
    expect(updated.md).toContain("补充说明")
    const after = (await source.getForEditor?.("ISS-18"))!
    expect(after.contentRev).toBe(2)
    expect(after.blocksJson).toContain("补充说明")
    await expect(source.updateContent?.({ issueId: "ISS-18", baseContentRev: 1, md: "x" })).rejects.toThrow(/conflict/)
    const viaMd = (await source.updateContent?.({ issueId: "ISS-18", baseContentRev: 2, md: "# 新正文" }))!
    expect(viaMd.md).toBe("# 新正文")
    await expect(source.updateContent?.({ issueId: "ISS-18", baseContentRev: 3, md: "x", blocksJson: "[]" }))
      .rejects.toThrow(/channel/)
  })

  it("writes sample properties with revision checks and refreshes assignees", async () => {
    const source = createSampleIssueSource()
    const update = source.updateIssue
    const setStatus = source.setStatus
    const setAssignees = source.setAssignees
    expect(update).toBeTruthy()
    expect(setStatus).toBeTruthy()
    expect(setAssignees).toBeTruthy()
    if (update === undefined || setStatus === undefined || setAssignees === undefined) return
    const before = (await source.get("ISS-21")).issue
    const updated = await update({
      issueId: "ISS-21",
      baseRev: before.rev,
      patch: { priority: "p3", milestone: "v2", labels: ["compat"] },
    })
    expect(updated.priority).toBe("p3")
    expect(updated.milestone).toBe("v2")
    expect(updated.labels).toEqual(["compat"])
    await expect(update({ issueId: "ISS-21", baseRev: before.rev, patch: { title: "stale" } }))
      .rejects.toThrow(/conflict/)
    const status = await setStatus({ issueId: "ISS-21", baseRev: updated.rev, status: "in_progress" })
    expect(status.status).toBe("in_progress")
    expect(await setAssignees({ issueId: "ISS-21", memberIds: ["a", "b", "a"] })).toEqual(["a", "b"])
    const detail = await source.get("ISS-21")
    expect(detail.assignees).toEqual(["a", "b"])
    expect(detail.issue.rev).toBe(status.rev + 1)
  })

  it("rejects a detail read for an unknown id", async () => {
    const source = createSampleIssueSource()
    await expect(source.get("ISS-missing")).rejects.toBeInstanceOf(Error)
  })

  it("lists and creates sample projects with idempotent request ids", async () => {
    const source = createSampleIssueSource()
    const before = await source.listProjects?.()
    expect(before?.length).toBeGreaterThan(0)
    const created = await source.createProject?.({ requestId: "req-p", title: "  新项目  ", key: "NEW", priority: "p1" })
    expect(created).toMatchObject({ id: "PRJ-3", key: "NEW", title: "新项目", status: "planned", priority: "p1" })
    expect(await source.createProject?.({ requestId: "req-p", title: "重复请求", key: "OTHER" })).toEqual(created)
    expect((await source.listProjects?.())?.some((entry) => entry.id === created?.id)).toBe(true)
    await expect(source.createProject?.({ requestId: "req-p2", title: "重复键", key: "NEW" })).rejects.toThrow(/taken/)
    await expect(source.createProject?.({ requestId: "req-p3", title: "  " })).rejects.toThrow(/title/)
    const updated = await source.updateProject?.({ projectId: created!.id, baseRev: 1, patch: { title: "改名", priority: "p0" } })
    expect(updated).toMatchObject({ title: "改名", priority: "p0", rev: 2 })
    await expect(source.updateProject?.({ projectId: created!.id, baseRev: 1, patch: { title: "过期" } })).rejects.toThrow(/conflict/)
    const archived = await source.archiveProject?.({ projectId: created!.id, baseRev: 2 })
    expect(archived?.status).toBe("archived")
    await expect(source.archiveProject?.({ projectId: created!.id, baseRev: 3 })).rejects.toThrow(/already archived/)
  })

  it("lists sample documents as a tree and creates folders and docs", async () => {
    const source = createSampleIssueSource()
    const tree = await source.documentTree?.()
    expect(tree?.length).toBeGreaterThan(0)
    const flat = await source.listDocuments?.()
    expect(flat?.some((entry) => entry.id === "DOC-3" && entry.source === "matter")).toBe(true)
    expect(flat?.some((entry) => entry.id === "DOC-7" && entry.source === "repo" && entry.repoPath !== undefined)).toBe(true)
    const editor = await source.getDocumentForEditor?.("DOC-3")
    expect(editor?.md).toContain("右栏")
    await expect(source.getDocumentForEditor?.("DOC-1")).rejects.toThrow(/folder/)

    const folder = await source.createDocument?.({ requestId: "req-d1", kind: "folder", source: "matter", title: "新文件夹" })
    expect(folder).toMatchObject({ id: "DOC-10", kind: "folder", path: "/DOC-10", visibility: "inherit" })
    expect(folder?.md).toBeUndefined()
    const child = await source.createDocument?.({
      requestId: "req-d2", kind: "doc", source: "matter", title: "子文档", parentId: folder!.id, md: "## 标题\n正文",
    })
    expect(child?.path).toBe(`/DOC-10/${child?.id}`)
    expect(child?.parentId).toBe("DOC-10")
    expect(await source.createDocument?.({ requestId: "req-d2", kind: "doc", source: "matter", title: "重复" })).toEqual(child)
    expect((await source.getDocumentForEditor?.(child!.id))?.md).toContain("正文")
    const repo = await source.createDocument?.({
      requestId: "req-d3", kind: "doc", source: "repo", title: "仓库笔记", repoId: "matter", repoPath: "notes/a.md", md: "# 笔记",
    })
    expect(repo).toMatchObject({ source: "repo", repoId: "matter", repoPath: "notes/a.md" })
    await expect(source.createDocument?.({ requestId: "req-d4", kind: "folder", source: "matter", title: "带正文文件夹", md: "x" })).rejects.toThrow(/folder/)
    await expect(source.createDocument?.({ requestId: "req-d5", kind: "doc", source: "repo", title: "缺字段", md: "x" })).rejects.toThrow(/repoId/)
    await expect(source.createDocument?.({ requestId: "req-d6", kind: "doc", source: "matter", title: "父不是文件夹", parentId: "DOC-3" })).rejects.toThrow(/not a folder/)
    await expect(source.createDocument?.({ requestId: "req-d7", kind: "doc", source: "matter", title: "双通道", md: "x", blocksJson: "[]" })).rejects.toThrow(/either Markdown or blocks/)
  })

  it("links and unlinks sample documents with role validation", async () => {
    const base = createSampleIssueSource()
    const before = await base.get("ISS-18")
    await base.linkDocument?.({ issueId: "ISS-18", documentId: "DOC-8", role: "reference" })
    const after = await base.get("ISS-18")
    expect(after.links).toContainEqual({ documentId: "DOC-8", role: "reference" })
    expect(after.issue.rev).toBe(before.issue.rev + 1)
    await base.linkDocument?.({ issueId: "ISS-18", documentId: "DOC-8", role: "reference" })
    expect((await base.get("ISS-18")).links.filter((link) => link.documentId === "DOC-8")).toHaveLength(1)
    await expect(base.linkDocument?.({ issueId: "ISS-18", documentId: "DOC-404", role: "reference" })).rejects.toThrow(/no document/)
    await expect(base.linkDocument?.({ issueId: "ISS-18", documentId: "DOC-8", role: "bogus" })).rejects.toThrow(/unknown link role/)
    expect(await base.unlinkDocument?.({ issueId: "ISS-18", documentId: "DOC-8", role: "reference" })).toBe(true)
    expect(await base.unlinkDocument?.({ issueId: "ISS-18", documentId: "DOC-8", role: "reference" })).toBe(false)
    expect((await base.get("ISS-18")).links.some((link) => link.documentId === "DOC-8")).toBe(false)
  })
})

describe("createMatterSource", () => {
  it("returns the sample handle when there is no gateway", () => {
    const handle = createMatterSource({})
    expect(handle.kind).toBe("sample")
  })

  it("mounts the generated contributions and reads through each namespace", async () => {
    const mounted: unknown[] = []
    const ns = namespace()
    const project: ProjectDto = {
      id: "PRJ-1",
      workspaceId: "default",
      key: "MATTER",
      title: "Matter 客户端 v2",
      status: "active",
      priority: "p1",
      rev: 1,
      createdAt: 1,
      updatedAt: 1,
    }
    const doc: DocumentDto = {
      id: "DOC-3",
      workspaceId: "default",
      kind: "doc",
      source: "matter",
      path: "/DOC-3",
      title: "规格",
      visibility: "inherit",
      md: "## 正文",
      rev: 1,
      contentRev: 1,
      createdAt: 1,
      updatedAt: 1,
    }
    const projects: MatterProjectsNamespace = {
      list: () => Promise.resolve(ok([project])),
      create: (request) => Promise.resolve(ok({ ...project, id: "PRJ-9", key: request.key ?? "PRJ9", title: request.title })),
      update: (request) => Promise.resolve(ok({ ...project, title: request.patch.title ?? project.title, rev: 2 })),
      archive: (request) => Promise.resolve(ok({ ...project, status: "archived", rev: request.baseRev + 1 })),
    }
    const documents: MatterDocumentsNamespace = {
      tree: () => Promise.resolve(ok([{ document: doc, children: [] }])),
      list: () => Promise.resolve(ok([doc])),
      get: (documentId) => Promise.resolve(ok({ ...doc, id: documentId })),
      getForEditor: (documentId) => Promise.resolve(ok({ id: documentId, md: "## 正文", blocksJson: "[]", contentRev: 1 })),
      create: (request) => Promise.resolve(ok({ ...doc, id: "DOC-9", title: request.title })),
    }
    const references: MatterReferencesNamespace = {
      documentReferences: (documentId) => Promise.resolve(ok({
        status: "ok", id: documentId, kind: "doc", source: "repo", title: "规范", visibility: "workspace",
        contentStatus: "ok", nodes: [{ kind: "paragraph", inline: [{ kind: "text", text: "正文" }] }],
        outgoing: [], incoming: [], deliverables: [],
      })),
      issueReferences: (issueId) => Promise.resolve(ok({
        status: "ok", id: issueId, title: "工单", issueType: "feature", issueStatus: "in_progress",
        contentStatus: "ok", nodes: [], outgoing: [], incoming: [], linkedDocuments: [],
      })),
    }
    const handle = createMatterSource({
      remote: { $mount: (contribution) => { mounted.push(contribution); return Promise.resolve() } },
      get: (name) => name === "remote.matterIssues"
        ? ns
        : name === "remote.matterProjects"
          ? projects
          : name === "remote.matterDocuments"
            ? documents
            : name === "remote.matterReferences"
              ? references
              : undefined,
    })
    expect(handle.kind).toBe("remote")
    expect(mounted).toHaveLength(5)
    const list = await handle.source.list()
    expect(list).toHaveLength(1)
    const got = await handle.source.get("ISS-18")
    expect(got.issue.id).toBe("ISS-18")
    const created = await handle.source.create({ requestId: "req-1", title: "通过 remote 新建", issueType: "task" })
    expect(created.id).toBe("ISS-99")
    const editor = await handle.source.getForEditor?.("ISS-18")
    expect(editor?.contentRev).toBe(1)
    const saved = await handle.source.updateContent?.({ issueId: "ISS-18", baseContentRev: 1, md: "新正文" })
    expect(saved?.md).toBe("新正文")

    expect(await handle.source.listProjects?.()).toEqual([project])
    const nextProject = await handle.source.createProject?.({ requestId: "req-p", title: "新项目", key: "NEW" })
    expect(nextProject).toMatchObject({ id: "PRJ-9", key: "NEW", title: "新项目" })
    expect((await handle.source.updateProject?.({ projectId: "PRJ-1", baseRev: 1, patch: { title: "改名" } }))?.title).toBe("改名")
    expect((await handle.source.archiveProject?.({ projectId: "PRJ-1", baseRev: 1 }))?.status).toBe("archived")

    expect((await handle.source.documentTree?.())?.[0]?.document.id).toBe("DOC-3")
    expect((await handle.source.listDocuments?.())?.[0]?.title).toBe("规格")
    expect((await handle.source.getDocument?.("DOC-3"))?.md).toBe("## 正文")
    expect((await handle.source.getDocumentForEditor?.("DOC-3"))?.contentRev).toBe(1)
    expect((await handle.source.createDocument?.({ requestId: "req-d", title: "新文档", kind: "doc", source: "matter" }))?.id).toBe("DOC-9")

    await expect(handle.source.linkDocument?.({ issueId: "ISS-18", documentId: "DOC-3", role: "reference" })).resolves.toBeUndefined()
    await expect(handle.source.unlinkDocument?.({ issueId: "ISS-18", documentId: "DOC-3", role: "reference" })).resolves.toBe(true)

    const docRefs = await handle.source.getDocumentReferences?.("DOC-3")
    expect(docRefs).toMatchObject({ status: "ok", id: "DOC-3", source: "repo", contentStatus: "ok" })
    const issueRefs = await handle.source.getIssueReferences?.("ISS-18")
    expect(issueRefs).toMatchObject({ status: "ok", id: "ISS-18", issueStatus: "in_progress" })
    const activity = await handle.source.getIssueActivity?.({ issueId: "ISS-18", limit: 8 })
    expect(activity).toEqual({ items: [] })
  })

  it("throws the Remote error when a call fails", async () => {
    const failure = new Error("issue/not-found")
    const bad = () => Promise.resolve({ ok: false, error: failure })
    const missing: unknown = {
      list: bad,
      get: bad,
      create: bad,
      getForEditor: bad,
      updateContent: bad,
      update: bad,
      setStatus: bad,
      setAssignees: bad,
      linkDocument: bad,
      unlinkDocument: bad,
      tree: bad,
      getForEditorDocument: bad,
      archive: bad,
      documentReferences: bad,
      issueReferences: bad,
    }
    const handle = createMatterSource({
      remote: { $mount: () => Promise.resolve() },
      get: () => missing,
    })
    await expect(handle.source.list()).rejects.toBe(failure)
    await expect(handle.source.get("ISS-404")).rejects.toBe(failure)
    await expect(handle.source.create({ requestId: "req-1", title: "失败", issueType: "task" })).rejects.toBe(failure)
    await expect(handle.source.getForEditor?.("ISS-18")).rejects.toBe(failure)
    await expect(handle.source.updateContent?.({ issueId: "ISS-18", baseContentRev: 1, md: "x" })).rejects.toBe(failure)
    await expect(handle.source.linkDocument?.({ issueId: "ISS-18", documentId: "DOC-3", role: "reference" })).rejects.toBe(failure)
    await expect(handle.source.unlinkDocument?.({ issueId: "ISS-18", documentId: "DOC-3", role: "reference" })).rejects.toBe(failure)
    await expect(handle.source.listProjects?.()).rejects.toBe(failure)
    await expect(handle.source.createProject?.({ requestId: "req-p", title: "失败" })).rejects.toBe(failure)
    await expect(handle.source.archiveProject?.({ projectId: "PRJ-1", baseRev: 1 })).rejects.toBe(failure)
    await expect(handle.source.documentTree?.()).rejects.toBe(failure)
    await expect(handle.source.createDocument?.({ requestId: "req-d", title: "失败", kind: "doc", source: "matter" })).rejects.toBe(failure)
    await expect(handle.source.getDocumentReferences?.("DOC-3")).rejects.toBe(failure)
    await expect(handle.source.getIssueReferences?.("ISS-18")).rejects.toBe(failure)
  })

  it("reports a missing namespace after the mount settles for each namespace", async () => {
    const handle = createMatterSource({
      remote: { $mount: () => Promise.resolve() },
      get: () => undefined,
    })
    await expect(handle.source.list()).rejects.toThrow(/matterIssues Remote namespace is unavailable/)
    await expect(handle.source.listProjects?.()).rejects.toThrow(/matterProjects Remote namespace is unavailable/)
    await expect(handle.source.listDocuments?.()).rejects.toThrow(/matterDocuments Remote namespace is unavailable/)
    await expect(handle.source.getDocumentReferences?.("DOC-3")).rejects.toThrow(/matterReferences Remote namespace is unavailable/)
  })

  it("propagates a failed mount to the first read of the affected namespace only", async () => {
    const failure = new Error("mount failed")
    const projects: MatterProjectsNamespace = {
      list: () => Promise.resolve(ok([])),
      create: () => Promise.reject(new Error("unused")),
      update: () => Promise.reject(new Error("unused")),
      archive: () => Promise.reject(new Error("unused")),
    }
    const handle = createMatterSource({
      remote: {
        $mount: (contribution) => contribution === PROJECT_REMOTE ? Promise.reject(failure) : Promise.resolve(),
      },
      get: (name) => name === "remote.matterProjects" ? projects : name === "remote.matterIssues" ? namespace() : undefined,
    })
    await expect(handle.source.listProjects?.()).rejects.toBe(failure)
    await expect(handle.source.list()).resolves.toHaveLength(1)
  })

  it("keeps work items readable when the references contribution fails to mount", async () => {
    const failure = new Error("references mount failed")
    const handle = createMatterSource({
      remote: {
        $mount: (contribution) => contribution === REFERENCES_REMOTE ? Promise.reject(failure) : Promise.resolve(),
      },
      get: (name) => name === "remote.matterIssues" ? namespace() : undefined,
    })
    await expect(handle.source.getDocumentReferences?.("DOC-3")).rejects.toBe(failure)
    await expect(handle.source.getIssueReferences?.("ISS-18")).rejects.toBe(failure)
    await expect(handle.source.list()).resolves.toHaveLength(1)
  })
})


const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 10))

function controlledEvents(): {
  readonly ns: MatterEventsNamespace
  emit(frame: EventFrameDto): void
} {
  const queue: EventFrameDto[] = []
  let wake: (() => void) | undefined
  const ns: MatterEventsNamespace = {
    follow: () => (async function* () {
      for (;;) {
        const next = queue.shift()
        if (next !== undefined) {
          yield next
          continue
        }
        await new Promise<void>((resolve) => { wake = resolve })
      }
    })(),
  }
  return {
    ns,
    emit(frame) {
      queue.push(frame)
      wake?.()
      wake = undefined
    },
  }
}

describe("live issue events", () => {
  it("invalidates only affected issue reads, refreshes lists, and notifies change subscribers", async () => {
    const base = namespace()
    let listCalls = 0
    const getCalls: string[] = []
    const issuesNs: MatterIssuesNamespace = {
      ...base,
      list: () => { listCalls += 1; return base.list() },
      get: (issueId) => { getCalls.push(issueId); return base.get(issueId) },
    }
    const events = controlledEvents()
    const handle = createMatterSource({
      remote: { $mount: () => Promise.resolve() },
      get: (name) => name === "remote.matterIssues" ? issuesNs : name === "remote.matterEvents" ? events.ns : undefined,
    })
    try {
      await handle.source.list()
      await handle.source.get("ISS-18")
      await handle.source.get("ISS-2")
      expect(listCalls).toBe(1)
      expect(getCalls).toEqual(["ISS-18", "ISS-2"])
      const changes: { kind: string; id: string }[] = []
      const off = handle.source.subscribeChanges?.((change) => { changes.push(change) })
      events.emit({ seq: 1, type: "issue/status", entityKind: "issue", entityId: "ISS-18", rev: 2, at: 1 })
      events.emit({ seq: 2, type: "issue/status", entityKind: "issue", entityId: "ISS-404", rev: 2, at: 2 })
      await tick()
      await tick()
      expect(changes).toEqual([{ kind: "issue", id: "ISS-18" }, { kind: "issue", id: "ISS-404" }])
      // Unrelated detail stays cached; list and changed detail reload once.
      await handle.source.get("ISS-2")
      expect(getCalls).toEqual(["ISS-18", "ISS-2"])
      await handle.source.get("ISS-18")
      expect(getCalls).toEqual(["ISS-18", "ISS-2", "ISS-18"])
      await handle.source.list()
      expect(listCalls).toBe(2)
      off?.()
      handle.dispose?.()
    } finally {
      handle.dispose?.()
    }
  })

  it("clears cached reads and notifies reset consumers when the stream falls behind retention", async () => {
    const base = namespace()
    let getCalls = 0
    const got: string[] = []
    const issuesNs: MatterIssuesNamespace = {
      ...base,
      get: (issueId) => { getCalls += 1; got.push(issueId); return base.get(issueId) },
    }
    const events = controlledEvents()
    const handle = createMatterSource({
      remote: { $mount: () => Promise.resolve() },
      get: (name) => name === "remote.matterIssues" ? issuesNs : name === "remote.matterEvents" ? events.ns : undefined,
    })
    try {
      const changes: { kind: string; id: string }[] = []
      await handle.source.list()
      await handle.source.get("ISS-18")
      expect(getCalls).toBe(1)
      const off = handle.source.subscribeChanges?.((change) => { changes.push(change) })
      events.emit({ seq: 0, type: "reset", entityKind: "", entityId: "", at: 1, reset: true })
      await tick()
      await tick()
      expect(changes).toEqual([{ kind: "reset", id: "" }])
      await handle.source.get("ISS-18")
      expect(getCalls).toBe(2)
      await handle.source.list()
      off?.()
      handle.dispose?.()
    } finally {
      handle.dispose?.()
    }
  })

  it("reconnects from the last applied cursor after an established stream disconnects", async () => {
    const base = namespace()
    const cursors: number[] = []
    let attempt = 0
    const eventsNs: MatterEventsNamespace = {
      follow: (request) => {
        cursors.push(request.since)
        attempt += 1
        const current = attempt
        return (async function* () {
          if (current === 1) {
            yield { seq: 5, type: "issue/status", entityKind: "issue", entityId: "ISS-18", rev: 2, at: 5 }
            throw new Error("stream disconnected")
          }
          yield { seq: 6, type: "issue/status", entityKind: "issue", entityId: "ISS-18", rev: 3, at: 6 }
        })()
      },
    }
    const handle = createMatterSource({
      remote: { $mount: () => Promise.resolve() },
      get: (name) => name === "remote.matterIssues" ? base : name === "remote.matterEvents" ? eventsNs : undefined,
    })
    try {
      await tick()
      await new Promise((resolve) => setTimeout(resolve, 320))
      expect(cursors).toEqual([0, 5])
      expect(attempt).toBeGreaterThanOrEqual(2)
      handle.dispose?.()
    } finally {
      handle.dispose?.()
    }
  })

  it("stops cleanly when the realtime host namespace is not mounted", async () => {
    const handle = createMatterSource({
      remote: { $mount: () => Promise.resolve() },
      get: (name) => name === "remote.matterIssues" ? namespace() : undefined,
    })
    try {
      await handle.source.list()
      await tick()
      expect(await handle.source.list()).toHaveLength(1)
      handle.dispose?.()
    } finally {
      handle.dispose?.()
    }
  })
})
