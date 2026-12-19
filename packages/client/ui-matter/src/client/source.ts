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
import type {
  CreateIssueRequest,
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
import type { DocumentReferencesDto, IssueReferencesDto } from "@matter/references-controller/types"
import type { MatterIssueSource, MatterSourceHandle } from "./contract/index.ts"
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

  const source: MatterIssueSource = {
    async list() {
      return unwrap(await (await issues()).list())
    },
    async get(issueId) {
      return unwrap(await (await issues()).get(issueId))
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
        case "matterIssues/list": return source.list()
        case "matterIssues/get": return source.get(String(args?.["issueId"]))
        case "matterIssues/create": return source.create(request as CreateIssueRequest)
        case "matterIssues/getForEditor": return source.getForEditor!(String(args?.["issueId"]))
        case "matterIssues/updateContent": return source.updateContent!(request as UpdateIssueContentRequest)
        case "matterIssues/update": return source.updateIssue!(request as UpdateIssueRequest)
        case "matterIssues/setStatus": return source.setStatus!(request as SetStatusRequest)
        case "matterIssues/setAssignees": return source.setAssignees!(request as SetAssigneesRequest)
        case "matterIssues/linkDocument": return source.linkDocument!(request as LinkDocumentRequest)
        case "matterIssues/unlinkDocument": return source.unlinkDocument!(request as LinkDocumentRequest)
        case "matterProjects/list": return source.listProjects!()
        case "matterProjects/create": return source.createProject!(request as CreateProjectRequest)
        case "matterProjects/update": return source.updateProject!(request as UpdateProjectRequest)
        case "matterProjects/archive": return source.archiveProject!(request as { readonly projectId: string; readonly baseRev: number })
        case "matterDocuments/list": return source.listDocuments!()
        case "matterDocuments/tree": return source.documentTree!()
        case "matterDocuments/get": return source.getDocument!(String(args?.["documentId"]))
        case "matterDocuments/getForEditor": return source.getDocumentForEditor!(String(args?.["documentId"]))
        case "matterDocuments/create": return source.createDocument!(request as CreateDocumentRequest)
        case "matterReferences/documentReferences": return source.getDocumentReferences!(String(args?.["documentId"]))
        case "matterReferences/issueReferences": return source.getIssueReferences!(String(args?.["issueId"]))
        default: throw new Error(`matter client transport: unknown method ${method}`)
      }
    },
  }
  return { kind: "remote", source: createClientDataSource(createMatterClient(transport)) }
}
