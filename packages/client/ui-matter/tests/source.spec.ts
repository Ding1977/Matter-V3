import { describe, expect, it } from "vitest"
import PROJECT_REMOTE from "@matter/project-controller/remote"
import REFERENCES_REMOTE from "@matter/references-controller/remote"
import IDENTITY_REMOTE from "@matter/identity-controller/remote"
import TEAM_REMOTE from "@matter/team-controller/remote"
import COMMENT_REMOTE from "@matter/comment-controller/remote"
import REALTIME_REMOTE from "@matter/realtime-controller/remote"
import type { EventFrameDto, FollowRequest } from "@matter/realtime-controller/types"
import {
  createClientDataSource,
  createMatterSource,
  MATTER_BOT_PROJECTION_SERVICE,
  type MatterDocumentsNamespace,
  type MatterEventsNamespace,
  type MatterCommentsNamespace,
  type MatterIssuesNamespace,
  type MatterProjectsNamespace,
  type MatterReferencesNamespace,
  type MatterTeamsNamespace,
  type RemoteCapableContext,
} from "../src/client/source.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import type {
  BotDetailDto,
  BotSummaryDto,
  DocumentDto,
  DocumentReferencesDto,
  IssueDetailDto,
  IssueDto,
  IssueReferencesDto,
  ProjectDto,
  TeamDto,
} from "../src/client/contract/index.ts"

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

/** Mutable Remote fixture whose reads reflect the latest write. */
function createRemoteFixture() {
  const calls: string[] = []
  const state = { title: "工单", status: "todo", linked: false, rev: 1 }
  const currentIssue = (overrides: Partial<IssueDto> = {}): IssueDto => ({
    id: "ISS-18",
    workspaceId: "default",
    title: state.title,
    status: state.status,
    issueType: "feature",
    priority: "p1",
    areas: [],
    labels: [],
    rev: state.rev,
    contentRev: state.rev,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  })
  const detail = (issueId: string): IssueDetailDto => ({
    issue: currentIssue({ id: issueId }),
    assignees: [],
    links: state.linked ? [{ documentId: "DOC-3", role: "reference" }] : [],
  })
  const issueReferences = (issueId: string): IssueReferencesDto => ({
    status: "ok",
    id: issueId,
    title: state.title,
    issueType: "feature",
    issueStatus: state.status,
    contentStatus: "ok",
    nodes: [],
    outgoing: [],
    incoming: [],
    linkedDocuments: state.linked
      ? [{ documentId: "DOC-3", role: "reference", title: "规格", kind: "doc", source: "matter" }]
      : [],
  })
  const documentReferences = (documentId: string): DocumentReferencesDto => ({
    status: "ok",
    id: documentId,
    kind: "doc",
    source: "matter",
    title: "规格",
    visibility: "workspace",
    contentStatus: "ok",
    nodes: [],
    outgoing: [],
    incoming: [],
    deliverables: state.linked
      ? [{ issueId: "ISS-18", role: "reference", title: state.title, issueType: "feature", issueStatus: state.status }]
      : [],
  })
  const issues: MatterIssuesNamespace = {
    list: () => {
      calls.push("matterIssues/list")
      return Promise.resolve(ok([currentIssue()]))
    },
    get: (issueId) => {
      calls.push("matterIssues/get")
      return Promise.resolve(ok(detail(issueId)))
    },
    getActivity: () => {
      calls.push("matterIssues/getActivity")
      return Promise.resolve(ok({ items: [] }))
    },
    create: (request) => {
      calls.push("matterIssues/create")
      state.title = request.title
      state.rev += 1
      return Promise.resolve(ok(currentIssue({ id: "ISS-99", title: request.title })))
    },
    getForEditor: (issueId) => {
      calls.push("matterIssues/getForEditor")
      return Promise.resolve(ok({ id: issueId, md: "正文", blocksJson: "[]", contentRev: state.rev }))
    },
    updateContent: (request) => {
      calls.push("matterIssues/updateContent")
      state.rev += 1
      return Promise.resolve(ok(currentIssue({ id: request.issueId, md: request.md ?? "" })))
    },
    update: (request) => {
      calls.push("matterIssues/update")
      state.rev += 1
      if (typeof request.patch.title === "string") state.title = request.patch.title
      return Promise.resolve(ok(currentIssue({ id: request.issueId })))
    },
    setStatus: (request) => {
      calls.push("matterIssues/setStatus")
      state.status = request.status
      state.rev += 1
      return Promise.resolve(ok(currentIssue({ id: request.issueId, status: request.status })))
    },
    setAssignees: (request) => {
      calls.push("matterIssues/setAssignees")
      return Promise.resolve(ok(request.memberIds))
    },
    linkDocument: () => {
      calls.push("matterIssues/linkDocument")
      state.linked = true
      state.rev += 1
      return Promise.resolve(ok(undefined))
    },
    unlinkDocument: () => {
      calls.push("matterIssues/unlinkDocument")
      const removed = state.linked
      state.linked = false
      if (removed) state.rev += 1
      return Promise.resolve(ok(removed))
    },
  }
  const projects: MatterProjectsNamespace = {
    list: () => {
      calls.push("matterProjects/list")
      return Promise.resolve(ok([]))
    },
    create: () => Promise.resolve(ok({} as ProjectDto)),
    update: () => Promise.resolve(ok({} as ProjectDto)),
    archive: () => Promise.resolve(ok({} as ProjectDto)),
  }
  const documents: MatterDocumentsNamespace = {
    tree: () => {
      calls.push("matterDocuments/tree")
      return Promise.resolve(ok([]))
    },
    list: () => {
      calls.push("matterDocuments/list")
      return Promise.resolve(ok([]))
    },
    get: (documentId) => Promise.resolve(ok({ id: documentId } as DocumentDto)),
    getForEditor: (documentId) => Promise.resolve(ok({ id: documentId, md: "", blocksJson: "[]", contentRev: 1 })),
    create: () => Promise.resolve(ok({} as DocumentDto)),
  }
  const references: MatterReferencesNamespace = {
    documentReferences: (documentId) => {
      calls.push("matterReferences/documentReferences")
      return Promise.resolve(ok(documentReferences(documentId)))
    },
    issueReferences: (issueId) => {
      calls.push("matterReferences/issueReferences")
      return Promise.resolve(ok(issueReferences(issueId)))
    },
  }
  const comments: MatterCommentsNamespace = {
    list: (entityKind, entityId) => {
      calls.push("matterComments/list")
      return Promise.resolve(ok([{ id: "CMT-1", entityKind, entityId, authorId: "USR-1", md: "旧评论", createdAt: 1 }]))
    },
    create: (request) => {
      calls.push("matterComments/create")
      return Promise.resolve(ok({
        id: "CMT-2", entityKind: request.entityKind, entityId: request.entityId,
        authorId: "USR-1", md: request.md, createdAt: 2,
      }))
    },
  }
  const ctx: RemoteCapableContext = {
    remote: { $mount: () => Promise.resolve() },
    get: (name) => name === "remote.matterIssues"
      ? issues
      : name === "remote.matterProjects"
        ? projects
        : name === "remote.matterDocuments"
          ? documents
          : name === "remote.matterReferences"
            ? references
            : name === "remote.matterComments"
              ? comments
              : undefined,
  }
  return { state, calls, issues, projects, documents, references, comments, ctx }
}

/** One controllable event stream, so tests decide when frames arrive. */
interface ControlledStream {
  readonly stream: AsyncIterable<EventFrameDto>
  push(frame: EventFrameDto): void
  end(): void
  fail(error: unknown): void
}

/** Build an async iterable whose frames are pushed by the test. */
function createControlledStream(): ControlledStream {
  const queue: EventFrameDto[] = []
  const waiters: {
    resolve: (result: IteratorResult<EventFrameDto>) => void
    reject: (error: unknown) => void
  }[] = []
  let ended = false
  let failure: unknown
  const stream: AsyncIterable<EventFrameDto> = {
    [Symbol.asyncIterator]() {
      return {
        next: () => {
          const frame = queue.shift()
          if (frame !== undefined) return Promise.resolve({ done: false, value: frame } as IteratorResult<EventFrameDto>)
          if (failure !== undefined) {
            const error = failure
            failure = undefined
            return Promise.reject(error)
          }
          if (ended) return Promise.resolve({ done: true, value: undefined } as IteratorResult<EventFrameDto>)
          return new Promise<IteratorResult<EventFrameDto>>((resolve, reject) => { waiters.push({ resolve, reject }) })
        },
        return: () => {
          ended = true
          for (const waiter of waiters.splice(0)) waiter.resolve({ done: true, value: undefined } as IteratorResult<EventFrameDto>)
          return Promise.resolve({ done: true, value: undefined } as IteratorResult<EventFrameDto>)
        },
      }
    },
  }
  return {
    stream,
    push(frame) {
      const waiter = waiters.shift()
      if (waiter !== undefined) waiter.resolve({ done: false, value: frame } as IteratorResult<EventFrameDto>)
      else queue.push(frame)
    },
    end() {
      ended = true
      for (const waiter of waiters.splice(0)) waiter.resolve({ done: true, value: undefined } as IteratorResult<EventFrameDto>)
    },
    fail(error) {
      const waiter = waiters.shift()
      if (waiter !== undefined) waiter.reject(error)
      else failure = error
    },
  }
}

/** End a fake stream when the source aborts its signal. */
function withAbort(stream: AsyncIterable<EventFrameDto>, signal: AbortSignal | undefined): AsyncIterable<EventFrameDto> {
  if (signal === undefined) return stream
  return {
    [Symbol.asyncIterator]() {
      const iterator = stream[Symbol.asyncIterator]()
      return {
        next: () => {
          if (signal.aborted) return Promise.resolve({ done: true, value: undefined } as IteratorResult<EventFrameDto>)
          return new Promise<IteratorResult<EventFrameDto>>((resolve, reject) => {
            const onAbort = (): void => { resolve({ done: true, value: undefined } as IteratorResult<EventFrameDto>) }
            signal.addEventListener("abort", onAbort, { once: true })
            iterator.next().then((result) => {
              signal.removeEventListener("abort", onAbort)
              resolve(result)
            }, (error: unknown) => {
              signal.removeEventListener("abort", onAbort)
              reject(error)
            })
          })
        },
        return: () => iterator.return?.() ?? Promise.resolve({ done: true, value: undefined } as IteratorResult<EventFrameDto>),
      }
    },
  }
}

/** An idle stream used when the test queued fewer streams than reconnects. */
function abortOnly(signal: AbortSignal | undefined): AsyncIterable<EventFrameDto> {
  return {
    [Symbol.asyncIterator]: () => ({
      next: () => signal === undefined
        ? new Promise<IteratorResult<EventFrameDto>>(() => undefined)
        : signal.aborted
          ? Promise.resolve({ done: true, value: undefined } as IteratorResult<EventFrameDto>)
          : new Promise<IteratorResult<EventFrameDto>>((resolve) => {
            signal.addEventListener("abort", () => {
              resolve({ done: true, value: undefined } as IteratorResult<EventFrameDto>)
            }, { once: true })
          }),
      return: () => Promise.resolve({ done: true, value: undefined } as IteratorResult<EventFrameDto>),
    }),
  }
}

/** Fake matterEvents namespace recording each follow request. */
function createEventFeed() {
  const calls: { request: FollowRequest; signal?: AbortSignal }[] = []
  const streams: ControlledStream[] = []
  const events: MatterEventsNamespace = {
    follow: (request, signal) => {
      calls.push(signal === undefined ? { request } : { request, signal })
      const controlled = streams.shift()
      return controlled === undefined ? abortOnly(signal) : withAbort(controlled.stream, signal)
    },
  }
  return { calls, streams, events }
}

/** One wire event frame. */
function frameOf(
  seq: number,
  kind: string,
  id: string,
  type = `${kind}/changed`,
  extra: Partial<EventFrameDto> = {},
): EventFrameDto {
  return { seq, type, entityKind: kind, entityId: id, at: 1, ...extra }
}

/** Poll until a test condition holds. */
async function waitFor(check: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for condition")
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

/** Let queued microtasks and the fake stream deliver a frame. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 20))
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
    if (source.listIssueProperties === undefined || source.createIssueProperty === undefined
      || source.updateIssueProperty === undefined || source.deleteIssueProperty === undefined) {
      throw new Error("client-data source is missing property methods")
    }
    await source.listIssueProperties()
    await source.createIssueProperty({ name: "风险", type: "select", options: ["高"] })
    await source.updateIssueProperty({ propertyId: "PRP-1", type: "checkbox" })
    await source.deleteIssueProperty({ propertyId: "PRP-1" })
    if (source.listTeams === undefined || source.getTeam === undefined || source.createTeam === undefined
      || source.updateTeam === undefined || source.setTeamMembers === undefined || source.archiveTeam === undefined
      || source.unarchiveTeam === undefined) {
      throw new Error("client-data source is missing team methods")
    }
    await source.listTeams({ includeArchived: true })
    await source.getTeam("TEAM-1")
    await source.createTeam({ requestId: "r-team", name: "平台组", visibility: "private", members: [{ memberId: "USR-1", role: "lead" }] })
    await source.updateTeam({ teamId: "TEAM-1", patch: { name: "平台组 2", visibility: "workspace" } })
    await source.setTeamMembers({ teamId: "TEAM-1", members: [{ memberId: "USR-1", role: "lead" }] })
    await source.archiveTeam("TEAM-1")
    await source.unarchiveTeam("TEAM-1")
    if (source.createComment === undefined || source.listComments === undefined) {
      throw new Error("client-data source is missing comment methods")
    }
    await source.createComment({ requestId: "r-comment", entityKind: "issue", entityId: "ISS-1", md: "评论" })
    await source.listComments("issue", "ISS-1")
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
      { method: "matterIssues/listProperties" },
      { method: "matterIssues/createProperty", args: { request: { name: "风险", type: "select", options: ["高"] } } },
      { method: "matterIssues/updateProperty", args: { request: { propertyId: "PRP-1", type: "checkbox" } } },
      { method: "matterIssues/deleteProperty", args: { request: { propertyId: "PRP-1" } } },
      { method: "matterTeams/list", args: { options: { includeArchived: true } } },
      { method: "matterTeams/get", args: { teamId: "TEAM-1" } },
      { method: "matterTeams/create", args: { request: { requestId: "r-team", name: "平台组", visibility: "private", members: [{ memberId: "USR-1", role: "lead" }] } } },
      { method: "matterTeams/update", args: { request: { teamId: "TEAM-1", patch: { name: "平台组 2", visibility: "workspace" } } } },
      { method: "matterTeams/setMembers", args: { request: { teamId: "TEAM-1", members: [{ memberId: "USR-1", role: "lead" }] } } },
      { method: "matterTeams/archive", args: { teamId: "TEAM-1" } },
      { method: "matterTeams/unarchive", args: { teamId: "TEAM-1" } },
      { method: "matterComments/create", args: { request: { requestId: "r-comment", entityKind: "issue", entityId: "ISS-1", md: "评论" } } },
      { method: "matterComments/list", args: { entityKind: "issue", entityId: "ISS-1" } },
    ])
  })

  it("forwards matterComments create and list through the remote namespace", async () => {
    const fixture = createRemoteFixture()
    const handle = createMatterSource(fixture.ctx)
    try {
      const created = await handle.source.createComment!({
        requestId: "r-cmt", entityKind: "issue", entityId: "ISS-18", md: "新评论",
      })
      expect(created).toMatchObject({ id: "CMT-2", md: "新评论" })
      const listed = await handle.source.listComments!("issue", "ISS-18")
      expect(listed).toHaveLength(1)
      expect(fixture.calls).toEqual(["matterComments/create", "matterComments/list"])
    } finally {
      handle.dispose?.()
    }
  })

  it("creates a work item that appears in the list and detail reads", async () => {
    const source = createSampleIssueSource()
    const created = await source.create({ requestId: "req-1", title: "新建的工单", issueType: "task", priority: "p2", md: "正文" })
    expect(created).toMatchObject({ title: "新建的工单", status: "todo", issueType: "task", priority: "p2", md: "正文" })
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
    expect(archived?.status).toBe("planned")
    expect(archived?.archivedAt).toBeTypeOf("number")
    expect((await source.listProjects?.())?.some((entry) => entry.id === created?.id)).toBe(false)
    expect((await source.listProjects?.({ includeArchived: true }))?.some((entry) => entry.id === created?.id)).toBe(true)
    await expect(source.archiveProject?.({ projectId: created!.id, baseRev: 3 })).rejects.toThrow(/already archived/)
    const restored = await source.unarchiveProject?.({ projectId: created!.id, baseRev: 3 })
    expect(restored?.archivedAt).toBeUndefined()
    expect(restored?.status).toBe("planned")
  })

  it("lists sample documents flat and creates documents without hierarchy", async () => {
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
    expect(folder).toMatchObject({ id: "DOC-10", kind: "folder", path: "/DOC-10", visibility: "workspace", status: "proposed" })
    expect(folder?.md).toBeUndefined()
    const child = await source.createDocument?.({
      requestId: "req-d2", kind: "doc", source: "matter", title: "子文档", parentId: folder!.id, md: "## 标题\n正文",
    })
    expect(child?.path).toBe(`/${child?.id}`)
    expect(child?.parentId).toBeUndefined()
    expect(await source.createDocument?.({ requestId: "req-d2", kind: "doc", source: "matter", title: "重复" })).toEqual(child)
    expect((await source.getDocumentForEditor?.(child!.id))?.md).toContain("正文")
    const repo = await source.createDocument?.({
      requestId: "req-d3", kind: "doc", source: "repo", title: "仓库笔记", repoId: "matter", repoPath: "notes/a.md", md: "# 笔记",
    })
    expect(repo).toMatchObject({ source: "repo", repoId: "matter", repoPath: "notes/a.md" })
    await expect(source.createDocument?.({ requestId: "req-d4", kind: "folder", source: "matter", title: "带正文文件夹", md: "x" })).rejects.toThrow(/folder/)
    await expect(source.createDocument?.({ requestId: "req-d5", kind: "doc", source: "repo", title: "缺字段", md: "x" })).rejects.toThrow(/repoId/)
    const nested = await source.createDocument?.({ requestId: "req-d6", kind: "doc", source: "matter", title: "嵌套子文档", parentId: "DOC-3" })
    expect(nested?.parentId).toBeUndefined()
    expect(nested?.path).toBe(`/${nested?.id}`)
    const nestedLegacy = await source.createDocument?.({ requestId: "req-d8", kind: "doc", source: "repo", title: "带层级", repoId: "matter", repoPath: "docs/a.md", docTier: "architecture", md: "# A" })
    expect(nestedLegacy?.docTier).toBe("architecture")
    await expect(source.createDocument?.({ requestId: "req-d7", kind: "doc", source: "matter", title: "双通道", md: "x", blocksJson: "[]" })).rejects.toThrow(/either Markdown or blocks/)
  })

  it("deletes only the current sample document regardless of legacy mode", async () => {
    const source = createSampleIssueSource()
    const root = await source.createDocument?.({ requestId: "r-root", kind: "doc", source: "matter", title: "根" })
    const child = await source.createDocument?.({ requestId: "r-child", kind: "doc", source: "matter", title: "子", parentId: root!.id })
    const grandchild = await source.createDocument?.({ requestId: "r-grand", kind: "doc", source: "matter", title: "孙", parentId: child!.id })
    expect(await source.deleteDocument?.({ documentId: child!.id, mode: "reparent" })).toBe(1)
    expect((await source.getDocument?.(root!.id))?.id).toBe(root!.id)
    expect((await source.getDocument?.(grandchild!.id))?.id).toBe(grandchild!.id)
    expect(await source.deleteDocument?.({ documentId: root!.id, mode: "cascade" })).toBe(1)
    expect((await source.getDocument?.(grandchild!.id))?.id).toBe(grandchild!.id)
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

  it("does not expose Bot projection ports when the host provides none", () => {
    const handle = createMatterSource({})
    expect(handle.source.listBots).toBeUndefined()
    expect(handle.source.getBot).toBeUndefined()
    expect(handle.source.openBotCreate).toBeUndefined()
    expect(handle.source.openBotSettings).toBeUndefined()
  })

  it("attaches Bot projection ports only when the host service exposes them", async () => {
    const fixture = createRemoteFixture()
    const calls: string[] = []
    const opened: string[] = []
    const summary: BotSummaryDto = { id: "BOT-1", name: "研究助理", purpose: "帮我看 CI 失败", model: "deepseek-chat" }
    const detail: BotDetailDto = { ...summary, agentPreset: "standard", soulPreview: "AI 助理" }
    const projection = {
      listBots: () => {
        calls.push("list")
        return Promise.resolve([summary])
      },
      getBot: (botId: string) => {
        calls.push(`get:${botId}`)
        return Promise.resolve(detail)
      },
      openBotCreate: () => { opened.push("create") },
      openBotSettings: (botId: string) => { opened.push(`settings:${botId}`) },
    }
    const handle = createMatterSource({
      ...fixture.ctx,
      get: name => name === MATTER_BOT_PROJECTION_SERVICE ? projection : fixture.ctx.get?.(name),
    })
    try {
      expect(typeof handle.source.listBots).toBe("function")
      expect(typeof handle.source.getBot).toBe("function")
      expect(await handle.source.listBots?.()).toEqual([summary])
      expect(await handle.source.getBot?.("BOT-1")).toEqual(detail)
      handle.source.openBotCreate?.()
      handle.source.openBotSettings?.("BOT-1")
      expect(calls).toEqual(["list", "get:BOT-1"])
      expect(opened).toEqual(["create", "settings:BOT-1"])
    } finally {
      handle.dispose?.()
    }

    const listOnly = createMatterSource({
      ...fixture.ctx,
      get: name => name === MATTER_BOT_PROJECTION_SERVICE ? { listBots: () => Promise.resolve([]) } : fixture.ctx.get?.(name),
    })
    try {
      expect(typeof listOnly.source.listBots).toBe("function")
      expect(listOnly.source.getBot).toBeUndefined()
      expect(listOnly.source.openBotCreate).toBeUndefined()
      expect(listOnly.source.openBotSettings).toBeUndefined()
    } finally {
      listOnly.dispose?.()
    }

    const malformed = createMatterSource({
      ...fixture.ctx,
      get: name => name === MATTER_BOT_PROJECTION_SERVICE ? { getBot: () => Promise.resolve(detail) } : fixture.ctx.get?.(name),
    })
    try {
      expect(malformed.source.listBots).toBeUndefined()
      expect(malformed.source.getBot).toBeUndefined()
    } finally {
      malformed.dispose?.()
    }

    const sample = createMatterSource({
      get: name => name === MATTER_BOT_PROJECTION_SERVICE ? projection : undefined,
    })
    expect(sample.kind).toBe("sample")
    expect(typeof sample.source.listBots).toBe("function")
    expect(await sample.source.listBots?.()).toEqual([summary])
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
      visibility: "workspace",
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
    const team: TeamDto = {
      id: "TEAM-1",
      workspaceId: "default",
      name: "平台组",
      slug: "platform",
      visibility: "workspace",
      createdBy: "USR-1",
      createdAt: 1,
      updatedAt: 1,
      members: [{ memberId: "USR-1", role: "lead", addedBy: "USR-1", addedAt: 1 }],
    }
    const teams: MatterTeamsNamespace = {
      list: () => Promise.resolve(ok([team])),
      get: (teamId) => Promise.resolve(ok({ ...team, id: teamId })),
      create: (request) => Promise.resolve(ok({ ...team, id: "TEAM-9", name: request.name })),
      update: (request) => Promise.resolve(ok({ ...team, name: request.patch.name ?? team.name })),
      setMembers: (request) => Promise.resolve(ok({ ...team, members: request.members.map((member, index) => ({ ...member, addedBy: "USR-1", addedAt: index + 1 })) })),
      archive: (teamId) => Promise.resolve(ok({ ...team, id: teamId, archivedAt: 2 })),
      unarchive: (teamId) => Promise.resolve(ok({ ...team, id: teamId })),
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
              : name === "remote.matterTeams"
                ? teams
                : undefined,
    })
    expect(handle.kind).toBe("remote")
    expect(mounted).toHaveLength(8)
    expect(mounted).toContain(REALTIME_REMOTE)
    expect(mounted).toContain(IDENTITY_REMOTE)
    expect(mounted).toContain(TEAM_REMOTE)
    expect(mounted).toContain(COMMENT_REMOTE)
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
    expect((await handle.source.listTeams?.())?.map(entry => entry.id)).toEqual(["TEAM-1"])
    expect((await handle.source.getTeam?.("TEAM-1"))?.name).toBe("平台组")
    expect((await handle.source.createTeam?.({ requestId: "req-team", name: "平台组" }))?.id).toBe("TEAM-9")
    expect((await handle.source.updateTeam?.({ teamId: "TEAM-1", patch: { name: "改名" } }))?.name).toBe("改名")
    expect((await handle.source.setTeamMembers?.({ teamId: "TEAM-1", members: [{ memberId: "USR-2", role: "lead" }] }))?.members[0]?.memberId).toBe("USR-2")
    expect((await handle.source.archiveTeam?.("TEAM-1"))?.archivedAt).toBe(2)
    expect((await handle.source.unarchiveTeam?.("TEAM-1"))?.archivedAt).toBeUndefined()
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
    await expect(handle.source.listTeams?.()).rejects.toBe(failure)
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
    await expect(handle.source.listTeams?.()).rejects.toThrow(/matterTeams Remote namespace is unavailable/)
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

describe("remote cache invalidation", () => {
  it("returns fresh issue and document references after link and unlink writes", async () => {
    const fixture = createRemoteFixture()
    const handle = createMatterSource(fixture.ctx)
    try {
      expect((await handle.source.getIssueReferences!("ISS-18")).status).toBe("ok")
      expect((await handle.source.getDocumentReferences!("DOC-3")).status).toBe("ok")
      expect((await handle.source.getIssueReferences!("ISS-18"))).toMatchObject({ linkedDocuments: [] })
      expect((await handle.source.getDocumentReferences!("DOC-3"))).toMatchObject({ deliverables: [] })

      const beforeLink = fixture.calls.length
      await handle.source.linkDocument!({ issueId: "ISS-18", documentId: "DOC-3", role: "reference" })

      expect((await handle.source.getIssueReferences!("ISS-18"))).toMatchObject({
        linkedDocuments: [{ documentId: "DOC-3", role: "reference" }],
      })
      expect((await handle.source.getDocumentReferences!("DOC-3"))).toMatchObject({
        deliverables: [{ issueId: "ISS-18", role: "reference" }],
      })
      expect(fixture.calls.slice(beforeLink)).toEqual([
        "matterIssues/linkDocument",
        "matterReferences/issueReferences",
        "matterReferences/documentReferences",
      ])

      const beforeUnlink = fixture.calls.length
      await expect(handle.source.unlinkDocument!({ issueId: "ISS-18", documentId: "DOC-3", role: "reference" })).resolves.toBe(true)

      expect((await handle.source.getIssueReferences!("ISS-18"))).toMatchObject({ linkedDocuments: [] })
      expect((await handle.source.getDocumentReferences!("DOC-3"))).toMatchObject({ deliverables: [] })
      expect(fixture.calls.slice(beforeUnlink)).toEqual([
        "matterIssues/unlinkDocument",
        "matterReferences/issueReferences",
        "matterReferences/documentReferences",
      ])
    } finally {
      handle.dispose?.()
    }
  })

  it("returns fresh list, detail, and references reads after a status write", async () => {
    const fixture = createRemoteFixture()
    const handle = createMatterSource(fixture.ctx)
    try {
      expect((await handle.source.list()).map((issue) => issue.status)).toEqual(["todo"])
      expect((await handle.source.get("ISS-18")).issue.status).toBe("todo")
      expect((await handle.source.getIssueReferences!("ISS-18")).status).toBe("ok")
      expect(await handle.source.getIssueReferences!("ISS-18")).toMatchObject({ issueStatus: "todo" })

      const beforeWrite = fixture.calls.length
      await handle.source.setStatus!({ issueId: "ISS-18", baseRev: 1, status: "done" })

      expect((await handle.source.list()).map((issue) => issue.status)).toEqual(["done"])
      expect((await handle.source.get("ISS-18")).issue.status).toBe("done")
      expect(await handle.source.getIssueReferences!("ISS-18")).toMatchObject({ issueStatus: "done" })
      expect(fixture.calls.slice(beforeWrite)).toEqual([
        "matterIssues/setStatus",
        "matterIssues/list",
        "matterIssues/get",
        "matterReferences/issueReferences",
      ])
    } finally {
      handle.dispose?.()
    }
  })

  it("forwards reads, writes, dependencies, and live events through the shared matterData service", async () => {
    const fixture = createRemoteFixture()
    const feed = createEventFeed()
    const first = createControlledStream()
    feed.streams.push(first)
    const reads: { method: string; args?: Readonly<Record<string, unknown>> }[] = []
    const writes: { method: string; args?: Readonly<Record<string, unknown>> }[] = []
    const deps: { method: string; args: Readonly<Record<string, unknown>> | undefined; entity: string }[] = []
    const dispatched: unknown[] = []
    let resets = 0
    let sharedCursor = 0
    const shared = {
      read: async <T>(method: string, args?: Readonly<Record<string, unknown>>): Promise<T> => {
        reads.push(args === undefined ? { method } : { method, args })
        if (method === "matterIssues/list" || method === "matterProjects/list") return [] as T
        if (method === "matterIssues/get") return {} as T
        if (method === "matterReferences/issueReferences") return { status: "ok", id: "ISS-18" } as T
        if (method === "matterReferences/documentReferences") return { status: "ok", id: "DOC-3" } as T
        return undefined as T
      },
      write: async <T>(method: string, args?: Readonly<Record<string, unknown>>): Promise<T> => {
        writes.push(args === undefined ? { method } : { method, args })
        return true as T
      },
      depend: (method: string, args: Readonly<Record<string, unknown>> | undefined, entity: string): void => {
        deps.push(args === undefined ? { method, args: undefined, entity } : { method, args, entity })
      },
      dispatch: (event: { seq: number }): void => {
        dispatched.push(event)
        if (event.seq > sharedCursor) sharedCursor = event.seq
      },
      dispatchReset: (): void => {
        resets += 1
        sharedCursor = 0
      },
      cursor: (): number => sharedCursor,
    }
    const ctx: RemoteCapableContext = {
      remote: { $mount: () => Promise.resolve() },
      get: (name) => name === "matterData"
        ? shared
        : name === "remote.matterEvents"
          ? feed.events
          : fixture.ctx.get?.(name),
    }
    const handle = createMatterSource(ctx)
    try {
      await waitFor(() => feed.calls.length === 1)
      await handle.source.list()
      await handle.source.get("ISS-18")
      await handle.source.getIssueReferences!("ISS-18")
      await handle.source.getDocumentReferences!("DOC-3")
      await handle.source.listProjects!()
      await handle.source.linkDocument!({ issueId: "ISS-18", documentId: "DOC-3", role: "reference" })

      expect(fixture.calls).toEqual([])
      expect(reads.map((call) => call.method)).toEqual([
        "matterIssues/list",
        "matterIssues/get",
        "matterReferences/issueReferences",
        "matterReferences/documentReferences",
        "matterProjects/list",
      ])
      expect(writes).toEqual([{
        method: "matterIssues/linkDocument",
        args: { request: { issueId: "ISS-18", documentId: "DOC-3", role: "reference" } },
      }])
      expect(deps).toContainEqual({ method: "matterIssues/list", args: undefined, entity: "issue:*" })
      expect(deps).toContainEqual({ method: "matterIssues/get", args: { issueId: "ISS-18" }, entity: "issue:ISS-18" })
      expect(deps).toContainEqual({ method: "matterReferences/issueReferences", args: { issueId: "ISS-18" }, entity: "issue:*" })
      expect(deps).toContainEqual({ method: "matterReferences/issueReferences", args: { issueId: "ISS-18" }, entity: "document:*" })
      expect(deps).toContainEqual({ method: "matterReferences/documentReferences", args: { documentId: "DOC-3" }, entity: "document:*" })
      expect(deps).toContainEqual({ method: "matterReferences/documentReferences", args: { documentId: "DOC-3" }, entity: "issue:*" })
      expect(deps).toContainEqual({ method: "matterProjects/list", args: { options: {} }, entity: "project:*" })

      const changes: { kind: string; id: string }[] = []
      const off = handle.source.subscribeChanges!((change) => { changes.push(change) })
      first.push(frameOf(7, "issue", "ISS-18", "issue/status"))
      await waitFor(() => changes.length === 1)
      expect(changes[0]).toEqual({ kind: "issue", id: "ISS-18" })
      expect(dispatched).toHaveLength(1)
      expect(dispatched[0]).toMatchObject({ seq: 7, entity: { kind: "issue", id: "ISS-18" } })

      first.push(frameOf(0, "", "", "reset", { reset: true }))
      await waitFor(() => changes.length === 2)
      expect(changes[1]).toEqual({ kind: "reset", id: "" })
      expect(resets).toBe(1)
      expect(sharedCursor).toBe(0)
      off()
    } finally {
      handle.dispose?.()
    }
    expect(feed.calls[0]?.signal?.aborted).toBe(true)
  })

  it("dispatches live events to cached reads and stops notifying after unsubscribe", async () => {
    const fixture = createRemoteFixture()
    const feed = createEventFeed()
    const first = createControlledStream()
    feed.streams.push(first)
    const ctx: RemoteCapableContext = {
      ...fixture.ctx,
      get: (name) => name === "remote.matterEvents" ? feed.events : fixture.ctx.get?.(name),
    }
    const handle = createMatterSource(ctx)
    try {
      await waitFor(() => feed.calls.length === 1)
      await handle.source.list()
      await handle.source.get("ISS-18")
      await handle.source.getIssueReferences!("ISS-18")
      await handle.source.listProjects!()
      expect(fixture.calls).toEqual([
        "matterIssues/list",
        "matterIssues/get",
        "matterReferences/issueReferences",
        "matterProjects/list",
      ])

      const changes: { kind: string; id: string }[] = []
      const off = handle.source.subscribeChanges!((change) => { changes.push(change) })
      first.push(frameOf(7, "issue", "ISS-18", "issue/status"))
      await waitFor(() => changes.length === 1)
      expect(changes[0]).toEqual({ kind: "issue", id: "ISS-18" })

      const afterEvent = fixture.calls.length
      await handle.source.list()
      await handle.source.get("ISS-18")
      await handle.source.getIssueReferences!("ISS-18")
      await handle.source.listProjects!()
      expect(fixture.calls.slice(afterEvent)).toEqual([
        "matterIssues/list",
        "matterIssues/get",
        "matterReferences/issueReferences",
      ])

      off()
      first.push(frameOf(8, "issue", "ISS-19", "issue/status"))
      await settle()
      expect(changes).toHaveLength(1)
      const afterUnsubscribe = fixture.calls.length
      await handle.source.list()
      expect(fixture.calls.slice(afterUnsubscribe)).toEqual(["matterIssues/list"])
    } finally {
      handle.dispose?.()
    }
    expect(feed.calls[0]?.signal?.aborted).toBe(true)
  })

  it("applies a reset, reconnects from the cursor, and aborts the stream on dispose", async () => {
    const fixture = createRemoteFixture()
    const feed = createEventFeed()
    const first = createControlledStream()
    const second = createControlledStream()
    feed.streams.push(first, second)
    const ctx: RemoteCapableContext = {
      ...fixture.ctx,
      get: (name) => name === "remote.matterEvents" ? feed.events : fixture.ctx.get?.(name),
    }
    const handle = createMatterSource(ctx)
    const changes: { kind: string; id: string }[] = []
    try {
      await waitFor(() => feed.calls.length === 1)
      expect(feed.calls[0]?.request).toEqual({ since: 0 })
      await handle.source.list()
      await handle.source.get("ISS-18")
      await handle.source.getIssueReferences!("ISS-18")
      await handle.source.listProjects!()
      handle.source.subscribeChanges!((change) => { changes.push(change) })

      first.push(frameOf(7, "issue", "ISS-18", "issue/status"))
      await waitFor(() => changes.length === 1)
      expect(changes[0]).toEqual({ kind: "issue", id: "ISS-18" })
      await handle.source.list()
      await handle.source.get("ISS-18")
      await handle.source.getIssueReferences!("ISS-18")

      first.fail(new Error("stream dropped"))
      await waitFor(() => feed.calls.length === 2)
      expect(feed.calls[1]?.request).toEqual({ since: 7 })

      second.push(frameOf(0, "", "", "reset", { reset: true }))
      await waitFor(() => changes.length === 2)
      expect(changes[1]).toEqual({ kind: "reset", id: "" })

      const afterReset = fixture.calls.length
      await handle.source.list()
      await handle.source.get("ISS-18")
      await handle.source.getIssueReferences!("ISS-18")
      await handle.source.listProjects!()
      expect(fixture.calls.slice(afterReset)).toEqual([
        "matterIssues/list",
        "matterIssues/get",
        "matterReferences/issueReferences",
        "matterProjects/list",
      ])

      second.end()
      await waitFor(() => feed.calls.length === 3)
      expect(feed.calls[2]?.request).toEqual({ since: 0 })
      handle.dispose?.()
      expect(feed.calls[2]?.signal?.aborted).toBe(true)
      expect(feed.calls[0]?.signal?.aborted).toBe(true)
    } finally {
      handle.dispose?.()
    }
  })
})
