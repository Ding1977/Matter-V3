/**
 * Pick the work-item source for this client: the generated `matterIssues`,
 * `matterProjects`, and `matterDocuments` Remote namespaces when a gateway
 * exists, the sample source when it does not.
 *
 * Mounting each generated contribution is what makes its namespace visible on
 * the client context; every call waits for its own mount so an early render
 * does not report a missing namespace. A failure in one namespace only fails
 * that namespace's calls, so work items stay readable when knowledge is down.
 *
 * @module @matter/ui-matter/client/source
 */

import ISSUE_REMOTE from "@matter/issue-controller/remote"
import PROJECT_REMOTE from "@matter/project-controller/remote"
import DOCUMENT_REMOTE from "@matter/document-controller/remote"
import REFERENCES_REMOTE from "@matter/references-controller/remote"
import REALTIME_REMOTE from "@matter/realtime-controller/remote"
import type { EventFrameDto, FollowRequest } from "@matter/realtime-controller/types"
import type {
  CreateIssueRequest,
  GetIssueActivityRequest,
  IssueActivityPageDto,
  IssueDetailDto,
  IssueDto,
  IssueEditorDto,
  LinkDocumentRequest,
  SetAssigneesRequest,
  SetStatusRequest,
  UpdateIssueContentRequest,
  UpdateIssueRequest,
} from "@matter/issue-controller/types"
import type {
  CreateProjectRequest,
  ProjectDto,
  UpdateProjectRequest,
} from "@matter/project-controller/types"
import type {
  CreateDocumentRequest,
  DocumentDto,
  DocumentEditorDto,
  DocumentTreeNodeDto,
} from "@matter/document-controller/types"
import { createMatterClient } from "@matter/client-data/cache"
import type { MatterClient, MatterEntityKind, MatterEvent } from "@matter/client-data/client"
import type { DocumentReferencesDto, IssueReferencesDto } from "@matter/references-controller/types"
import type { MatterIssueChange, MatterIssueSource, MatterSourceHandle } from "./contract/index.ts"
import { createSampleIssueSource } from "./sample.ts"

/** Minimal `matterData` service shape published by `@matter/client-data/client`. */
export interface MatterDataClient {
  read<T>(method: string, args?: Readonly<Record<string, unknown>>, options?: Readonly<{ refresh?: boolean }>): Promise<T>
  write<T>(method: string, args?: Readonly<Record<string, unknown>>): Promise<T>
}

/** One Remote outcome, as the generated client returns it. */
interface RemoteResult<T> {
  readonly ok: boolean
  readonly value?: T
  readonly error?: unknown
}

/** The generated `matterIssues` namespace surface this client reads. */
export interface MatterIssuesNamespace {
  list(): Promise<RemoteResult<readonly IssueDto[]>>
  get(issueId: string): Promise<RemoteResult<IssueDetailDto>>
  getActivity(request: GetIssueActivityRequest): Promise<RemoteResult<IssueActivityPageDto>>
  create(request: CreateIssueRequest): Promise<RemoteResult<IssueDto>>
  getForEditor(issueId: string): Promise<RemoteResult<IssueEditorDto>>
  updateContent(request: UpdateIssueContentRequest): Promise<RemoteResult<IssueDto>>
  update(request: UpdateIssueRequest): Promise<RemoteResult<IssueDto>>
  setStatus(request: SetStatusRequest): Promise<RemoteResult<IssueDto>>
  setAssignees(request: SetAssigneesRequest): Promise<RemoteResult<readonly string[]>>
  linkDocument(request: LinkDocumentRequest): Promise<RemoteResult<void>>
  unlinkDocument(request: LinkDocumentRequest): Promise<RemoteResult<boolean>>
}

/** The generated `matterProjects` namespace surface this client reads. */
export interface MatterProjectsNamespace {
  list(): Promise<RemoteResult<readonly ProjectDto[]>>
  create(request: CreateProjectRequest): Promise<RemoteResult<ProjectDto>>
  update(request: UpdateProjectRequest): Promise<RemoteResult<ProjectDto>>
  archive(request: { readonly projectId: string; readonly baseRev: number }): Promise<RemoteResult<ProjectDto>>
}

/** The generated `matterDocuments` namespace surface this client reads. */
export interface MatterDocumentsNamespace {
  tree(): Promise<RemoteResult<readonly DocumentTreeNodeDto[]>>
  list(): Promise<RemoteResult<readonly DocumentDto[]>>
  get(documentId: string): Promise<RemoteResult<DocumentDto>>
  getForEditor(documentId: string): Promise<RemoteResult<DocumentEditorDto>>
  create(request: CreateDocumentRequest): Promise<RemoteResult<DocumentDto>>
}

/** The generated `matterReferences` namespace surface this client reads. */
export interface MatterReferencesNamespace {
  documentReferences(documentId: string): Promise<RemoteResult<DocumentReferencesDto>>
  issueReferences(issueId: string): Promise<RemoteResult<IssueReferencesDto>>
}

/** Generated `matterEvents` namespace surface used by the live invalidation feed. */
export interface MatterEventsNamespace {
  follow(request: FollowRequest, signal?: AbortSignal): AsyncIterable<EventFrameDto>
}

/** Convert one wire frame into the cache event shape; malformed field JSON is ignored. */
function eventOfFrame(frame: EventFrameDto): MatterEvent | undefined {
  if (frame.reset === true || frame.type === "reset") return undefined
  let fields: MatterEvent["fields"]
  if (typeof frame.fieldsJson === "string") {
    try {
      const parsed: unknown = JSON.parse(frame.fieldsJson)
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        fields = parsed as Readonly<Record<string, { readonly from: unknown; readonly to: unknown }>>
      }
    } catch {
      fields = undefined
    }
  }
  return {
    seq: frame.seq,
    type: frame.type,
    entity: { kind: frame.entityKind as MatterEntityKind, id: frame.entityId },
    ...(frame.rev === undefined ? {} : { rev: frame.rev }),
    ...(fields === undefined ? {} : { fields }),
    ...(frame.ids === undefined ? {} : { ids: frame.ids }),
    ...(frame.invalidate === undefined ? {} : { invalidate: frame.invalidate }),
  }
}

/** Minimal gateway surface the source mounts the generated contribution on. */
export interface RemoteCapableContext {
  readonly remote?: { $mount(contribution: unknown): Promise<unknown> }
  get?(name: string): unknown
}

/** Turn one generation error into an Error. */
function asError(error: unknown, fallback: string): Error {
  return error instanceof Error ? error : new Error(fallback)
}

/** Unwrap one Remote result or throw its error. */
function unwrap<T>(result: RemoteResult<T>): T {
  if (result.ok !== true || result.value === undefined) throw asError(result.error, "matter: remote call failed")
  return result.value
}

/** Unwrap one void Remote result, where success carries no value. */
function unwrapVoid(result: RemoteResult<void>): void {
  if (result.ok !== true) throw asError(result.error, "matter: remote call failed")
}

/** Build the page port over the cached `@matter/client-data` service. */
export function createClientDataSource(client: MatterDataClient): MatterIssueSource {
  const read = <T>(method: string, args?: Readonly<Record<string, unknown>>): Promise<T> => client.read<T>(method, args)
  const write = <T>(method: string, args?: Readonly<Record<string, unknown>>): Promise<T> => client.write<T>(method, args)
  return {
    list: () => read<readonly IssueDto[]>("matterIssues/list"),
    get: issueId => read<IssueDetailDto>("matterIssues/get", { issueId }),
    getIssueActivity: request => read<IssueActivityPageDto>("matterIssues/getActivity", { request }),
    create: request => write<IssueDto>("matterIssues/create", { request }),
    getForEditor: issueId => read<IssueEditorDto>("matterIssues/getForEditor", { issueId }),
    updateContent: request => write<IssueDto>("matterIssues/updateContent", { request }),
    updateIssue: request => write<IssueDto>("matterIssues/update", { request }),
    setStatus: request => write<IssueDto>("matterIssues/setStatus", { request }),
    setAssignees: request => write<readonly string[]>("matterIssues/setAssignees", { request }),
    linkDocument: async request => { await write<void>("matterIssues/linkDocument", { request }) },
    unlinkDocument: request => write<boolean>("matterIssues/unlinkDocument", { request }),
    listProjects: () => read<readonly ProjectDto[]>("matterProjects/list"),
    createProject: request => write<ProjectDto>("matterProjects/create", { request }),
    updateProject: request => write<ProjectDto>("matterProjects/update", { request }),
    archiveProject: request => write<ProjectDto>("matterProjects/archive", { request }),
    listDocuments: () => read<readonly DocumentDto[]>("matterDocuments/list"),
    documentTree: () => read<readonly DocumentTreeNodeDto[]>("matterDocuments/tree"),
    getDocument: documentId => read<DocumentDto>("matterDocuments/get", { documentId }),
    getDocumentForEditor: documentId => read<DocumentEditorDto>("matterDocuments/getForEditor", { documentId }),
    createDocument: request => write<DocumentDto>("matterDocuments/create", { request }),
    getDocumentReferences: documentId => read<DocumentReferencesDto>("matterReferences/documentReferences", { documentId }),
    getIssueReferences: issueId => read<IssueReferencesDto>("matterReferences/issueReferences", { issueId }),
  }
}

/** Build the source for this client context. */
export function createMatterSource(ctx: RemoteCapableContext): MatterSourceHandle {
  const remote = ctx.remote
  if (remote === undefined) return { kind: "sample", source: createSampleIssueSource() }

  const mount = (contribution: unknown): Promise<unknown> => {
    let mounting: Promise<unknown>
    try {
      mounting = remote.$mount(contribution)
    } catch (error) {
      mounting = Promise.reject(asError(error, "matter: could not mount remote"))
    }
    // Observe the failure here so an early mount rejection is not unhandled; the
    // first read still observes the same rejection.
    void mounting.catch(() => undefined)
    return mounting
  }
  const issuesMounted = mount(ISSUE_REMOTE)
  const projectsMounted = mount(PROJECT_REMOTE)
  const documentsMounted = mount(DOCUMENT_REMOTE)
  const referencesMounted = mount(REFERENCES_REMOTE)
  const realtimeMounted = mount(REALTIME_REMOTE)

  function namespace<T>(name: string): T {
    const found = ctx.get?.(name)
    if (found === undefined || found === null) throw new Error(`${name.slice("remote.".length)} Remote namespace is unavailable`)
    return found as T
  }
  const issues = async (): Promise<MatterIssuesNamespace> => {
    await issuesMounted
    return namespace<MatterIssuesNamespace>("remote.matterIssues")
  }
  const projects = async (): Promise<MatterProjectsNamespace> => {
    await projectsMounted
    return namespace<MatterProjectsNamespace>("remote.matterProjects")
  }
  const documents = async (): Promise<MatterDocumentsNamespace> => {
    await documentsMounted
    return namespace<MatterDocumentsNamespace>("remote.matterDocuments")
  }
  const references = async (): Promise<MatterReferencesNamespace> => {
    await referencesMounted
    return namespace<MatterReferencesNamespace>("remote.matterReferences")
  }

  const rawSource: MatterIssueSource = {
    async list() {
      return unwrap(await (await issues()).list())
    },
    async get(issueId) {
      return unwrap(await (await issues()).get(issueId))
    },
    async getIssueActivity(request) {
      return unwrap(await (await issues()).getActivity(request))
    },
    async create(request) {
      return unwrap(await (await issues()).create(request))
    },
    async getForEditor(issueId) {
      return unwrap(await (await issues()).getForEditor(issueId))
    },
    async updateContent(request) {
      return unwrap(await (await issues()).updateContent(request))
    },
    async updateIssue(request) {
      return unwrap(await (await issues()).update(request))
    },
    async setStatus(request) {
      return unwrap(await (await issues()).setStatus(request))
    },
    async setAssignees(request) {
      return unwrap(await (await issues()).setAssignees(request))
    },
    async linkDocument(request) {
      unwrapVoid(await (await issues()).linkDocument(request))
    },
    async unlinkDocument(request) {
      return unwrap(await (await issues()).unlinkDocument(request))
    },
    async listProjects() {
      return unwrap(await (await projects()).list())
    },
    async createProject(request) {
      return unwrap(await (await projects()).create(request))
    },
    async updateProject(request) {
      return unwrap(await (await projects()).update(request))
    },
    async archiveProject(request) {
      return unwrap(await (await projects()).archive(request))
    },
    async listDocuments() {
      return unwrap(await (await documents()).list())
    },
    async documentTree() {
      return unwrap(await (await documents()).tree())
    },
    async getDocument(documentId) {
      return unwrap(await (await documents()).get(documentId))
    },
    async getDocumentForEditor(documentId) {
      return unwrap(await (await documents()).getForEditor(documentId))
    },
    async createDocument(request) {
      return unwrap(await (await documents()).create(request))
    },
    async getDocumentReferences(documentId) {
      return unwrap(await (await references()).documentReferences(documentId))
    },
    async getIssueReferences(issueId) {
      return unwrap(await (await references()).issueReferences(issueId))
    },
  }

  // The page port is backed by the shared @matter/client-data cache. The
  // transport below is the only place that knows the generated Remote
  // namespaces; pages and ports never reach the gateway directly.
  const transport: { call(method: string, args?: Readonly<Record<string, unknown>>): Promise<unknown> } = {
    async call(method, args) {
      const request = args?.["request"]
      switch (method) {
        case "matterIssues/list": return rawSource.list()
        case "matterIssues/get": return rawSource.get(String(args?.["issueId"]))
        case "matterIssues/getActivity": return rawSource.getIssueActivity!(request as GetIssueActivityRequest)
        case "matterIssues/create": return rawSource.create(request as CreateIssueRequest)
        case "matterIssues/getForEditor": return rawSource.getForEditor!(String(args?.["issueId"]))
        case "matterIssues/updateContent": return rawSource.updateContent!(request as UpdateIssueContentRequest)
        case "matterIssues/update": return rawSource.updateIssue!(request as UpdateIssueRequest)
        case "matterIssues/setStatus": return rawSource.setStatus!(request as SetStatusRequest)
        case "matterIssues/setAssignees": return rawSource.setAssignees!(request as SetAssigneesRequest)
        case "matterIssues/linkDocument": return rawSource.linkDocument!(request as LinkDocumentRequest)
        case "matterIssues/unlinkDocument": return rawSource.unlinkDocument!(request as LinkDocumentRequest)
        case "matterProjects/list": return rawSource.listProjects!()
        case "matterProjects/create": return rawSource.createProject!(request as CreateProjectRequest)
        case "matterProjects/update": return rawSource.updateProject!(request as UpdateProjectRequest)
        case "matterProjects/archive": return rawSource.archiveProject!(request as { readonly projectId: string; readonly baseRev: number })
        case "matterDocuments/list": return rawSource.listDocuments!()
        case "matterDocuments/tree": return rawSource.documentTree!()
        case "matterDocuments/get": return rawSource.getDocument!(String(args?.["documentId"]))
        case "matterDocuments/getForEditor": return rawSource.getDocumentForEditor!(String(args?.["documentId"]))
        case "matterDocuments/create": return rawSource.createDocument!(request as CreateDocumentRequest)
        case "matterReferences/documentReferences": return rawSource.getDocumentReferences!(String(args?.["documentId"]))
        case "matterReferences/issueReferences": return rawSource.getIssueReferences!(String(args?.["issueId"]))
        default: throw new Error(`matter client transport: unknown method ${method}`)
      }
    },
  }
  const cache: MatterClient = createMatterClient(transport)
  const baseSource = createClientDataSource(cache)
  const listeners = new Set<(change: MatterIssueChange) => void>()
  const emitChange = (change: MatterIssueChange): void => {
    for (const listener of [...listeners]) listener(change)
  }

  // Register read/entity dependencies after each successful read so live events
  // invalidate the exact detail key plus the list that contains that issue.
  const source: MatterIssueSource = {
    ...baseSource,
    async list() {
      const issues = await baseSource.list()
      cache.depend("matterIssues/list", undefined, "issue:*")
      return issues
    },
    async get(issueId) {
      const detail = await baseSource.get(issueId)
      cache.depend("matterIssues/get", { issueId }, `issue:${issueId}`)
      return detail
    },
    async getIssueActivity(request) {
      const page = await baseSource.getIssueActivity!(request)
      cache.depend("matterIssues/getActivity", { request }, `issue:${request.issueId}`)
      return page
    },
    async create(request) {
      const created = await baseSource.create(request)
      cache.depend("matterIssues/get", { issueId: created.id }, `issue:${created.id}`)
      return created
    },
    subscribeChanges(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }

  const abort = new AbortController()
  let disposed = false
  const wait = (ms: number): Promise<void> => new Promise((resolve) => {
    if (disposed || abort.signal.aborted) { resolve(); return }
    const done = (): void => {
      clearTimeout(timer)
      abort.signal.removeEventListener("abort", done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    abort.signal.addEventListener("abort", done, { once: true })
  })

  const followEvents = async (): Promise<void> => {
    await realtimeMounted.catch(() => undefined)
    if (disposed) return
    let events: MatterEventsNamespace
    try {
      events = namespace<MatterEventsNamespace>("remote.matterEvents")
    } catch {
      // Realtime host is optional: pages stay usable on one-shot reads and write invalidation.
      return
    }
    let connected = false
    let retry = 0
    while (!disposed) {
      let advanced = false
      try {
        const stream = events.follow({ since: cache.cursor() }, abort.signal)
        for await (const frame of stream) {
          if (disposed) break
          connected = true
          if (frame.reset === true || frame.type === "reset") {
            cache.dispatchReset()
            emitChange({ kind: frame.entityKind || "reset", id: frame.entityId })
            continue
          }
          const event = eventOfFrame(frame)
          if (event === undefined) continue
          cache.dispatch(event)
          emitChange({ kind: frame.entityKind, id: frame.entityId })
          retry = 0
          advanced = true
        }
      } catch {
        if (disposed) break
      }
      if (disposed) break
      // A namespace that never accepted the stream is treated as "not mounted";
      // an established stream that disconnected reconnects from the cache cursor.
      if (!connected && !advanced) return
      const delay = Math.min(5_000, 250 * 2 ** retry)
      retry += 1
      await wait(delay)
    }
  }
  void followEvents().catch(() => undefined)

  return {
    kind: "remote",
    source,
    dispose: () => {
      disposed = true
      abort.abort()
      listeners.clear()
    },
  }
}
