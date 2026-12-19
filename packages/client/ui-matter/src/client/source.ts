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
  CreateMilestoneRequest,
  CreateProjectRequest,
  CreateProjectUpdateRequest,
  DeleteMilestoneRequest,
  DeleteProjectUpdateRequest,
  ProjectDto,
  ProjectMilestoneDto,
  ProjectMilestoneEditorDto,
  ProjectUpdateDto,
  ProjectUpdateEditorDto,
  ReorderMilestonesRequest,
  SetProjectMembersRequest,
  UnarchiveProjectRequest,
  UpdateMilestoneContentRequest,
  UpdateMilestoneRequest,
  UpdateProjectRequest,
  UpdateProjectUpdateRequest,
} from "@matter/project-controller/types"
import type {
  CreateDocumentRequest,
  DocumentDto,
  DocumentEditorDto,
  DocumentTreeNodeDto,
  UpdateDocumentContentRequest,
  UpdateDocumentRequest,
} from "@matter/document-controller/types"
import type { DocumentReferencesDto, IssueReferencesDto } from "@matter/references-controller/types"
import type { MatterIssueSource, MatterSourceHandle } from "./contract/index.ts"
import { createSampleIssueSource } from "./sample.ts"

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
  list(options?: { readonly includeArchived?: boolean }): Promise<RemoteResult<readonly ProjectDto[]>>
  create(request: CreateProjectRequest): Promise<RemoteResult<ProjectDto>>
  update(request: UpdateProjectRequest): Promise<RemoteResult<ProjectDto>>
  setMembers?(request: SetProjectMembersRequest): Promise<RemoteResult<ProjectDto>>
  archive(request: { readonly projectId: string; readonly baseRev: number }): Promise<RemoteResult<ProjectDto>>
  unarchive?(request: UnarchiveProjectRequest): Promise<RemoteResult<ProjectDto>>
  listMilestones?(projectId: string): Promise<RemoteResult<readonly ProjectMilestoneDto[]>>
  getMilestoneForEditor?(milestoneId: string): Promise<RemoteResult<ProjectMilestoneEditorDto>>
  createMilestone?(request: CreateMilestoneRequest): Promise<RemoteResult<ProjectMilestoneDto>>
  updateMilestone?(request: UpdateMilestoneRequest): Promise<RemoteResult<ProjectMilestoneDto>>
  updateMilestoneContent?(request: UpdateMilestoneContentRequest): Promise<RemoteResult<ProjectMilestoneDto>>
  deleteMilestone?(request: DeleteMilestoneRequest): Promise<RemoteResult<ProjectMilestoneDto>>
  reorderMilestones?(request: ReorderMilestonesRequest): Promise<RemoteResult<readonly ProjectMilestoneDto[]>>
  listUpdates?(projectId: string): Promise<RemoteResult<readonly ProjectUpdateDto[]>>
  getUpdateForEditor?(updateId: string): Promise<RemoteResult<ProjectUpdateEditorDto>>
  createUpdate?(request: CreateProjectUpdateRequest): Promise<RemoteResult<ProjectUpdateDto>>
  updateUpdate?(request: UpdateProjectUpdateRequest): Promise<RemoteResult<ProjectUpdateDto>>
  deleteUpdate?(request: DeleteProjectUpdateRequest): Promise<RemoteResult<ProjectUpdateDto>>
}

/** The generated `matterDocuments` namespace surface this client reads. */
export interface MatterDocumentsNamespace {
  tree(): Promise<RemoteResult<readonly DocumentTreeNodeDto[]>>
  list(): Promise<RemoteResult<readonly DocumentDto[]>>
  get(documentId: string): Promise<RemoteResult<DocumentDto>>
  getForEditor(documentId: string): Promise<RemoteResult<DocumentEditorDto>>
  create(request: CreateDocumentRequest): Promise<RemoteResult<DocumentDto>>
  update?(request: UpdateDocumentRequest): Promise<RemoteResult<DocumentDto>>
  updateContent?(request: UpdateDocumentContentRequest): Promise<RemoteResult<DocumentDto>>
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
    async listProjects(options) {
      return unwrap(await (await projects()).list(options ?? {}))
    },
    async createProject(request) {
      return unwrap(await (await projects()).create(request))
    },
    async updateProject(request) {
      return unwrap(await (await projects()).update(request))
    },
    async setProjectMembers(request) {
      const ns = await projects()
      if (ns.setMembers === undefined) throw new Error("matterProjects.setMembers Remote method is unavailable")
      return unwrap(await ns.setMembers(request))
    },
    async archiveProject(request) {
      return unwrap(await (await projects()).archive(request))
    },
    async unarchiveProject(request) {
      const ns = await projects()
      if (ns.unarchive === undefined) throw new Error("matterProjects.unarchive Remote method is unavailable")
      return unwrap(await ns.unarchive(request))
    },
    async listMilestones(projectId) {
      const ns = await projects()
      if (ns.listMilestones === undefined) throw new Error("matterProjects.listMilestones Remote method is unavailable")
      return unwrap(await ns.listMilestones(projectId))
    },
    async getMilestoneForEditor(milestoneId) {
      const ns = await projects()
      if (ns.getMilestoneForEditor === undefined) throw new Error("matterProjects.getMilestoneForEditor Remote method is unavailable")
      return unwrap(await ns.getMilestoneForEditor(milestoneId))
    },
    async createMilestone(request) {
      const ns = await projects()
      if (ns.createMilestone === undefined) throw new Error("matterProjects.createMilestone Remote method is unavailable")
      return unwrap(await ns.createMilestone(request))
    },
    async updateMilestone(request) {
      const ns = await projects()
      if (ns.updateMilestone === undefined) throw new Error("matterProjects.updateMilestone Remote method is unavailable")
      return unwrap(await ns.updateMilestone(request))
    },
    async updateMilestoneContent(request) {
      const ns = await projects()
      if (ns.updateMilestoneContent === undefined) throw new Error("matterProjects.updateMilestoneContent Remote method is unavailable")
      return unwrap(await ns.updateMilestoneContent(request))
    },
    async deleteMilestone(request) {
      const ns = await projects()
      if (ns.deleteMilestone === undefined) throw new Error("matterProjects.deleteMilestone Remote method is unavailable")
      return unwrap(await ns.deleteMilestone(request))
    },
    async reorderMilestones(request) {
      const ns = await projects()
      if (ns.reorderMilestones === undefined) throw new Error("matterProjects.reorderMilestones Remote method is unavailable")
      return unwrap(await ns.reorderMilestones(request))
    },
    async listUpdates(projectId) {
      const ns = await projects()
      if (ns.listUpdates === undefined) throw new Error("matterProjects.listUpdates Remote method is unavailable")
      return unwrap(await ns.listUpdates(projectId))
    },
    async getUpdateForEditor(updateId) {
      const ns = await projects()
      if (ns.getUpdateForEditor === undefined) throw new Error("matterProjects.getUpdateForEditor Remote method is unavailable")
      return unwrap(await ns.getUpdateForEditor(updateId))
    },
    async createUpdate(request) {
      const ns = await projects()
      if (ns.createUpdate === undefined) throw new Error("matterProjects.createUpdate Remote method is unavailable")
      return unwrap(await ns.createUpdate(request))
    },
    async updateUpdate(request) {
      const ns = await projects()
      if (ns.updateUpdate === undefined) throw new Error("matterProjects.updateUpdate Remote method is unavailable")
      return unwrap(await ns.updateUpdate(request))
    },
    async deleteUpdate(request) {
      const ns = await projects()
      if (ns.deleteUpdate === undefined) throw new Error("matterProjects.deleteUpdate Remote method is unavailable")
      return unwrap(await ns.deleteUpdate(request))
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
    async updateDocument(request) {
      const ns = await documents()
      if (ns.update === undefined) throw new Error("matterDocuments.update Remote method is unavailable")
      return unwrap(await ns.update(request))
    },
    async updateDocumentContent(request) {
      const ns = await documents()
      if (ns.updateContent === undefined) throw new Error("matterDocuments.updateContent Remote method is unavailable")
      return unwrap(await ns.updateContent(request))
    },
    async getDocumentReferences(documentId) {
      return unwrap(await (await references()).documentReferences(documentId))
    },
    async getIssueReferences(issueId) {
      return unwrap(await (await references()).issueReferences(issueId))
    },
  }
  return { kind: "remote", source }
}
