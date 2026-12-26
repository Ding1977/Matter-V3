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
import IDENTITY_REMOTE from "@matter/identity-controller/remote"
import TEAM_REMOTE from "@matter/team-controller/remote"
import COMMENT_REMOTE from "@matter/comment-controller/remote"
import REALTIME_REMOTE from "@matter/realtime-controller/remote"
import type {
  AgentChannelOptionDto,
  AgentRegistrationCodeDto,
  CreateAgentRegistrationCodeRequest,
  CreateOwnTokenRequest,
  ExternalIdentityDto,
  GrantResourceRequest,
  InviteCreatedDto,
  InviteDto,
  InviteMemberRequest,
  IssuedTokenDto,
  ListResourceGrantsRequest,
  ResourceGrantDto,
  RevokeResourceRequest,
  MemberChannelDto,
  MemberDirectoryDto,
  MemberDto,
  MemberProfileDto,
  PersonalTokenDto,
  RegisterAgentRequest,
  RegisteredAgentDto,
  RotatedTokenDto,
  RotateOwnTokenRequest,
  SessionDto,
  SetAccountStatusRequest,
  SetMemberRoleRequest,
  UpdateWorkspaceRequest,
  WhoAmIDto,
  WorkspaceDto,
} from "@matter/identity-controller/types"
import type {
  CreateTeamRequest,
  SetTeamMembersRequest,
  TeamDto,
  TeamListOptions,
  UpdateTeamRequest,
} from "@matter/team-controller/types"
import type { CommentDto, CreateCommentRequest } from "@matter/comment-controller/types"
import type { EventFrameDto, FollowRequest } from "@matter/realtime-controller/types"
import type {
  CreateIssuePropertyRequest,
  CreateIssueRequest,
  IssueSessionLinkDto,
  CreateLabelRequest,
  DeleteIssuePropertyRequest,
  DeleteLabelRequest,
  GetIssueActivityRequest,
  IssueActivityItemDto,
  IssueActivityPageDto,
  IssueDetailDto,
  IssueDto,
  IssueEditorDto,
  IssueListFilters,
  IssuePropertyDto,
  LabelDto,
  LinkDocumentRequest,
  SetAssigneesRequest,
  SetStatusRequest,
  UpdateIssueContentRequest,
  UpdateIssuePropertyRequest,
  UpdateIssueRequest,
  UpdateLabelRequest,
} from "@matter/issue-controller/types"
import type {
  AddProjectLinkRequest,
  CreateMilestoneRequest,
  CreateProjectRequest,
  CreateProjectUpdateRequest,
  CreateSavedViewRequest,
  DeleteMilestoneRequest,
  DeleteProjectUpdateRequest,
  DeleteSavedViewRequest,
  GetProjectActivityRequest,
  ListSavedViewsRequest,
  ProjectActivityPageDto,
  ProjectDto,
  ProjectExternalLinkDto,
  ProjectMilestoneDto,
  ProjectMilestoneEditorDto,
  ProjectTrashRequest,
  ProjectUpdateDto,
  ProjectUpdateEditorDto,
  ReorderMilestonesRequest,
  ReorderSavedViewsRequest,
  SavedViewDto,
  SetProjectMembersRequest,
  UnarchiveProjectRequest,
  UpdateMilestoneContentRequest,
  UpdateMilestoneRequest,
  UpdateProjectRequest,
  UpdateProjectUpdateRequest,
  UpdateSavedViewRequest,
} from "@matter/project-controller/types"
import type {
  AddDocumentRelationRequest,
  CreateDocumentRequest,
  DeleteDocumentRequest,
  DocumentActivityPageDto,
  DocumentDto,
  DocumentEditorDto,
  DocumentLinkSummaryDto,
  DocumentRelationDto,
  DocumentRelationsDto,
  DocumentTreeNodeDto,
  GetDocumentActivityRequest,
  RemoveDocumentRelationRequest,
  UpdateDocumentContentRequest,
  UpdateDocumentRequest,
} from "@matter/document-controller/types"
import { createMatterClient } from "@matter/client-data/cache"
import type { MatterEntityKind, MatterEvent } from "@matter/client-data/cache"
import type { DocumentReferencesDto, IssueReferencesDto } from "@matter/references-controller/types"
import type { BotDetailDto, BotSummaryDto, MatterIssueChange, MatterIssueSource, MatterSourceHandle,
  SessionLinkDto,
} from "./contract/index.ts"
import { createSampleIssueSource } from "./sample.ts"

/** Minimal `matterData` service shape published by `@matter/client-data/client`. */
export interface MatterDataClient {
  read<T>(method: string, args?: Readonly<Record<string, unknown>>, options?: Readonly<{ refresh?: boolean }>): Promise<T>
  write<T>(method: string, args?: Readonly<Record<string, unknown>>): Promise<T>
  depend?(method: string, args: Readonly<Record<string, unknown>> | undefined, entity: string): void
  dispatch?(event: MatterEvent): void
  dispatchReset?(): void
  cursor?(): number
}

/** One Remote outcome, as the generated client returns it. */
interface RemoteResult<T> {
  readonly ok: boolean
  readonly value?: T
  readonly error?: unknown
}

/** The generated `matterIssues` namespace surface this client reads. */
export interface MatterIssuesNamespace {
  list(options?: IssueListFilters): Promise<RemoteResult<readonly IssueDto[]>>
  get(issueId: string): Promise<RemoteResult<IssueDetailDto>>
  getActivity(request: GetIssueActivityRequest): Promise<RemoteResult<IssueActivityPageDto>>
  create(request: CreateIssueRequest): Promise<RemoteResult<IssueDto>>
  getForEditor(issueId: string): Promise<RemoteResult<IssueEditorDto>>
  updateContent(request: UpdateIssueContentRequest): Promise<RemoteResult<IssueDto>>
  update(request: UpdateIssueRequest): Promise<RemoteResult<IssueDto>>
  setStatus(request: SetStatusRequest): Promise<RemoteResult<IssueDto>>
  setAssignees(request: SetAssigneesRequest): Promise<RemoteResult<readonly string[]>>
  trash?(issueId: string): Promise<RemoteResult<IssueDto>>
  restore?(issueId: string): Promise<RemoteResult<IssueDto>>
  linkDocument(request: LinkDocumentRequest): Promise<RemoteResult<void>>
  unlinkDocument(request: LinkDocumentRequest): Promise<RemoteResult<boolean>>
  listProperties?(): Promise<RemoteResult<readonly IssuePropertyDto[]>>
  createProperty?(request: CreateIssuePropertyRequest): Promise<RemoteResult<IssuePropertyDto>>
  updateProperty?(request: UpdateIssuePropertyRequest): Promise<RemoteResult<IssuePropertyDto>>
  deleteProperty?(request: DeleteIssuePropertyRequest): Promise<RemoteResult<void>>
  listLabels?(): Promise<RemoteResult<readonly LabelDto[]>>
  createLabel?(request: CreateLabelRequest): Promise<RemoteResult<LabelDto>>
  updateLabel?(request: UpdateLabelRequest): Promise<RemoteResult<LabelDto>>
  deleteLabel?(request: DeleteLabelRequest): Promise<RemoteResult<LabelDto>>
  getSessions?(issueId: string): Promise<RemoteResult<readonly IssueSessionLinkDto[]>>
}

/** The generated `matterProjects` namespace surface this client reads. */
export interface MatterProjectsNamespace {
  list(options?: { readonly includeArchived?: boolean; readonly includeDeleted?: boolean }): Promise<RemoteResult<readonly ProjectDto[]>>
  create(request: CreateProjectRequest): Promise<RemoteResult<ProjectDto>>
  update(request: UpdateProjectRequest): Promise<RemoteResult<ProjectDto>>
  setMembers?(request: SetProjectMembersRequest): Promise<RemoteResult<ProjectDto>>
  archive(request: { readonly projectId: string; readonly baseRev: number }): Promise<RemoteResult<ProjectDto>>
  unarchive?(request: UnarchiveProjectRequest): Promise<RemoteResult<ProjectDto>>
  trash?(request: ProjectTrashRequest): Promise<RemoteResult<ProjectDto>>
  restore?(request: ProjectTrashRequest): Promise<RemoteResult<ProjectDto>>
  purge?(request: ProjectTrashRequest): Promise<RemoteResult<ProjectDto>>
  listActivity?(request: GetProjectActivityRequest): Promise<RemoteResult<ProjectActivityPageDto>>
  listLinks?(projectId: string): Promise<RemoteResult<readonly ProjectExternalLinkDto[]>>
  addLink?(request: AddProjectLinkRequest): Promise<RemoteResult<ProjectExternalLinkDto>>
  listViews?(request: ListSavedViewsRequest): Promise<RemoteResult<readonly SavedViewDto[]>>
  createView?(request: CreateSavedViewRequest): Promise<RemoteResult<SavedViewDto>>
  updateView?(request: UpdateSavedViewRequest): Promise<RemoteResult<SavedViewDto>>
  deleteView?(request: DeleteSavedViewRequest): Promise<RemoteResult<SavedViewDto>>
  reorderViews?(request: ReorderSavedViewsRequest): Promise<RemoteResult<readonly SavedViewDto[]>>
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
  getActivity?(request: GetDocumentActivityRequest): Promise<RemoteResult<DocumentActivityPageDto>>
  listLinks?(documentId: string): Promise<RemoteResult<readonly DocumentLinkSummaryDto[]>>
  listRelations?(documentId: string): Promise<RemoteResult<DocumentRelationsDto>>
  addRelation?(request: AddDocumentRelationRequest): Promise<RemoteResult<DocumentRelationDto>>
  removeRelation?(request: RemoveDocumentRelationRequest): Promise<RemoteResult<boolean>>
  delete?(request: DeleteDocumentRequest): Promise<RemoteResult<number>>
}

/** The generated `matterReferences` namespace surface this client reads. */
export interface MatterReferencesNamespace {
  documentReferences(documentId: string): Promise<RemoteResult<DocumentReferencesDto>>
  issueReferences(issueId: string): Promise<RemoteResult<IssueReferencesDto>>
}

/** The generated `matterIdentity` namespace surface this client reads. */
export interface MatterIdentityNamespace {
  whoami(): Promise<RemoteResult<WhoAmIDto>>
  registerAgent(request: RegisterAgentRequest): Promise<RemoteResult<RegisteredAgentDto>>
  createAgentRegistrationCode(request: CreateAgentRegistrationCodeRequest): Promise<RemoteResult<AgentRegistrationCodeDto>>
  listAgentChannels(): Promise<RemoteResult<readonly AgentChannelOptionDto[]>>
  listMemberChannels(): Promise<RemoteResult<readonly MemberChannelDto[]>>
  getWorkspace(): Promise<RemoteResult<WorkspaceDto>>
  updateWorkspace(request: UpdateWorkspaceRequest): Promise<RemoteResult<WorkspaceDto>>
  listMembers(): Promise<RemoteResult<readonly MemberDto[]>>
  listMemberDirectory(): Promise<RemoteResult<MemberDirectoryDto>>
  getMemberProfile(userId: string): Promise<RemoteResult<MemberProfileDto>>
  inviteMember(request: InviteMemberRequest): Promise<RemoteResult<InviteCreatedDto>>
  listInvites(): Promise<RemoteResult<readonly InviteDto[]>>
  revokeInvite(inviteId: string): Promise<RemoteResult<boolean>>
  setMemberRole(request: SetMemberRoleRequest): Promise<RemoteResult<MemberDto>>
  removeMember(userId: string): Promise<RemoteResult<boolean>>
  setAccountStatus(request: SetAccountStatusRequest): Promise<RemoteResult<MemberDto>>
  listOwnTokens(): Promise<RemoteResult<readonly PersonalTokenDto[]>>
  createOwnToken(request: CreateOwnTokenRequest): Promise<RemoteResult<IssuedTokenDto>>
  revokeOwnToken(tokenId: string): Promise<RemoteResult<boolean>>
  rotateOwnToken(request: RotateOwnTokenRequest): Promise<RemoteResult<RotatedTokenDto>>
  listOwnSessions(): Promise<RemoteResult<readonly SessionDto[]>>
  listUserTokens(userId: string): Promise<RemoteResult<readonly PersonalTokenDto[]>>
  listUserSessions(userId: string): Promise<RemoteResult<readonly SessionDto[]>>
  listOwnExternalIdentities(): Promise<RemoteResult<readonly ExternalIdentityDto[]>>
  listUserExternalIdentities(userId: string): Promise<RemoteResult<readonly ExternalIdentityDto[]>>
  listResourceGrants?(request: ListResourceGrantsRequest): Promise<RemoteResult<readonly ResourceGrantDto[]>>
  grantResource?(request: GrantResourceRequest): Promise<RemoteResult<ResourceGrantDto>>
  revokeResource?(request: RevokeResourceRequest): Promise<RemoteResult<boolean>>
}

/** The generated `matterTeams` namespace surface this client reads. */
export interface MatterTeamsNamespace {
  list(options?: TeamListOptions): Promise<RemoteResult<readonly TeamDto[]>>
  get(teamId: string): Promise<RemoteResult<TeamDto>>
  create(request: CreateTeamRequest): Promise<RemoteResult<TeamDto>>
  update(request: UpdateTeamRequest): Promise<RemoteResult<TeamDto>>
  setMembers(request: SetTeamMembersRequest): Promise<RemoteResult<TeamDto>>
  archive(teamId: string): Promise<RemoteResult<TeamDto>>
  unarchive(teamId: string): Promise<RemoteResult<TeamDto>>
}

/** The generated `matterComments` namespace surface this client reads. */
export interface MatterCommentsNamespace {
  list(entityKind: string, entityId: string): Promise<RemoteResult<readonly CommentDto[]>>
  create(request: CreateCommentRequest): Promise<RemoteResult<CommentDto>>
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

/** Host service name for the optional read-only Bot projection. */
export const MATTER_BOT_PROJECTION_SERVICE = "matterBotProjection"

/** Optional host-provided read-only Bot projection backed by the Bot registry. */
export interface MatterBotProjection {
  /** List visible Bots; the Bot plugin performs its own permission filtering. */
  listBots(): Promise<readonly BotSummaryDto[]>
  /** Read one Bot detail projection. */
  getBot?(botId: string): Promise<BotDetailDto>
  /** Open the host Bot creation surface; never a Matter write. */
  openBotCreate?(): void
  /** Open the host Bot settings surface for one Bot. */
  openBotSettings?(botId: string): void
}

/** Minimal gateway surface the source mounts the generated contribution on. */
export interface RemoteCapableContext {
  readonly remote?: { $mount(contribution: unknown): Promise<unknown> }
  get?(name: string): unknown
}

/** Read the optional host Bot projection service, if one is mounted. */
function botProjectionOf(ctx: RemoteCapableContext): MatterBotProjection | undefined {
  let candidate: unknown
  try {
    candidate = ctx.get?.(MATTER_BOT_PROJECTION_SERVICE)
  } catch {
    return undefined
  }
  if (typeof candidate !== "object" || candidate === null) return undefined
  const projection = candidate as Partial<MatterBotProjection>
  if (typeof projection.listBots !== "function") return undefined
  return projection as MatterBotProjection
}

/** Attach Bot projection ports only when the host provides them. */
function withBotProjection(source: MatterIssueSource, ctx: RemoteCapableContext): MatterIssueSource {
  const projection = botProjectionOf(ctx)
  if (projection === undefined) return source
  const attached: MatterIssueSource = { ...source }
  const listBots = projection.listBots.bind(projection)
  attached.listBots = () => listBots()
  if (typeof projection.getBot === "function") {
    const getBot = projection.getBot.bind(projection)
    attached.getBot = (botId: string) => getBot(botId)
  }
  if (typeof projection.openBotCreate === "function") {
    const openBotCreate = projection.openBotCreate.bind(projection)
    attached.openBotCreate = () => { openBotCreate() }
  }
  if (typeof projection.openBotSettings === "function") {
    const openBotSettings = projection.openBotSettings.bind(projection)
    attached.openBotSettings = (botId: string) => { openBotSettings(botId) }
  }
  return attached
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

/** Convert wire session links from workers into the UI session projection. */
function toSessionLinks(rows: readonly IssueSessionLinkDto[]): readonly SessionLinkDto[] {
  return rows.map((row, index) => ({
    sessionId: row.sessionId,
    role: index === 0 ? "primary" : "participant",
    title: `${row.provider} · ${row.workerId}`,
    provider: row.provider,
    workerId: row.workerId,
    handoffId: row.handoffId,
    issueId: row.issueId,
    createdAt: row.createdAt,
  }))
}

/** Build the page port over the cached `@matter/client-data` service. */
export function createClientDataSource(client: MatterDataClient): MatterIssueSource {
  function read<T>(method: string, args?: Readonly<Record<string, unknown>>): Promise<T> {
    return client.read<T>(method, args)
  }
  function write<T>(method: string, args?: Readonly<Record<string, unknown>>): Promise<T> {
    return client.write<T>(method, args)
  }
  return {
    list: options => options === undefined
      ? read<readonly IssueDto[]>("matterIssues/list")
      : read<readonly IssueDto[]>("matterIssues/list", { options }),
    get: issueId => read<IssueDetailDto>("matterIssues/get", { issueId }),
    getIssueActivity: request => read<IssueActivityPageDto>("matterIssues/getActivity", { request }),
    getIssueSessions: issueId => read<readonly IssueSessionLinkDto[]>("matterIssues/getSessions", { issueId }).then(toSessionLinks),
    createComment: request => write<CommentDto>("matterComments/create", { request }),
    listComments: (entityKind, entityId) => read<readonly CommentDto[]>("matterComments/list", { entityKind, entityId }),
    create: request => write<IssueDto>("matterIssues/create", { request }),
    getForEditor: issueId => read<IssueEditorDto>("matterIssues/getForEditor", { issueId }),
    updateContent: request => write<IssueDto>("matterIssues/updateContent", { request }),
    updateIssue: request => write<IssueDto>("matterIssues/update", { request }),
    setStatus: request => write<IssueDto>("matterIssues/setStatus", { request }),
    setAssignees: request => write<readonly string[]>("matterIssues/setAssignees", { request }),
    trashIssue: issueId => write<IssueDto>("matterIssues/trash", { issueId }),
    restoreIssue: issueId => write<IssueDto>("matterIssues/restore", { issueId }),
    linkDocument: async request => { await write<void>("matterIssues/linkDocument", { request }) },
    unlinkDocument: request => write<boolean>("matterIssues/unlinkDocument", { request }),
    listIssueProperties: () => read<readonly IssuePropertyDto[]>("matterIssues/listProperties"),
    createIssueProperty: request => write<IssuePropertyDto>("matterIssues/createProperty", { request }),
    updateIssueProperty: request => write<IssuePropertyDto>("matterIssues/updateProperty", { request }),
    deleteIssueProperty: async request => { await write<void>("matterIssues/deleteProperty", { request }) },
    listLabels: () => read<readonly LabelDto[]>("matterIssues/listLabels"),
    createLabel: request => write<LabelDto>("matterIssues/createLabel", { request }),
    updateLabel: request => write<LabelDto>("matterIssues/updateLabel", { request }),
    deleteLabel: request => write<LabelDto>("matterIssues/deleteLabel", { request }),
    listProjects: options => read<readonly ProjectDto[]>("matterProjects/list", { options: options ?? {} }),
    createProject: request => write<ProjectDto>("matterProjects/create", { request }),
    updateProject: request => write<ProjectDto>("matterProjects/update", { request }),
    setProjectMembers: request => write<ProjectDto>("matterProjects/setMembers", { request }),
    openWorkspaceHub: () => undefined,
    archiveProject: request => write<ProjectDto>("matterProjects/archive", { request }),
    unarchiveProject: request => write<ProjectDto>("matterProjects/unarchive", { request }),
    trashProject: request => write<ProjectDto>("matterProjects/trash", { request }),
    restoreProject: request => write<ProjectDto>("matterProjects/restore", { request }),
    purgeProject: request => write<ProjectDto>("matterProjects/purge", { request }),
    listProjectActivity: request => read<ProjectActivityPageDto>("matterProjects/listActivity", { request }),
    listProjectLinks: projectId => read<readonly ProjectExternalLinkDto[]>("matterProjects/listLinks", { projectId }),
    addProjectLink: request => write<ProjectExternalLinkDto>("matterProjects/addLink", { request }),
    listViews: request => read<readonly SavedViewDto[]>("matterProjects/listViews", { request }),
    createView: request => write<SavedViewDto>("matterProjects/createView", { request }),
    updateView: request => write<SavedViewDto>("matterProjects/updateView", { request }),
    deleteView: request => write<SavedViewDto>("matterProjects/deleteView", { request }),
    reorderViews: request => write<readonly SavedViewDto[]>("matterProjects/reorderViews", { request }),
    listMilestones: projectId => read<readonly ProjectMilestoneDto[]>("matterProjects/listMilestones", { projectId }),
    getMilestoneForEditor: milestoneId => read<ProjectMilestoneEditorDto>("matterProjects/getMilestoneForEditor", { milestoneId }),
    createMilestone: request => write<ProjectMilestoneDto>("matterProjects/createMilestone", { request }),
    updateMilestone: request => write<ProjectMilestoneDto>("matterProjects/updateMilestone", { request }),
    updateMilestoneContent: request => write<ProjectMilestoneDto>("matterProjects/updateMilestoneContent", { request }),
    deleteMilestone: request => write<ProjectMilestoneDto>("matterProjects/deleteMilestone", { request }),
    reorderMilestones: request => write<readonly ProjectMilestoneDto[]>("matterProjects/reorderMilestones", { request }),
    listUpdates: projectId => read<readonly ProjectUpdateDto[]>("matterProjects/listUpdates", { projectId }),
    getUpdateForEditor: updateId => read<ProjectUpdateEditorDto>("matterProjects/getUpdateForEditor", { updateId }),
    createUpdate: request => write<ProjectUpdateDto>("matterProjects/createUpdate", { request }),
    updateUpdate: request => write<ProjectUpdateDto>("matterProjects/updateUpdate", { request }),
    deleteUpdate: request => write<ProjectUpdateDto>("matterProjects/deleteUpdate", { request }),
    listTeams: options => read<readonly TeamDto[]>("matterTeams/list", { options: options ?? {} }),
    getTeam: teamId => read<TeamDto>("matterTeams/get", { teamId }),
    createTeam: request => write<TeamDto>("matterTeams/create", { request }),
    updateTeam: request => write<TeamDto>("matterTeams/update", { request }),
    setTeamMembers: request => write<TeamDto>("matterTeams/setMembers", { request }),
    archiveTeam: teamId => write<TeamDto>("matterTeams/archive", { teamId }),
    unarchiveTeam: teamId => write<TeamDto>("matterTeams/unarchive", { teamId }),
    listDocuments: () => read<readonly DocumentDto[]>("matterDocuments/list"),
    documentTree: () => read<readonly DocumentTreeNodeDto[]>("matterDocuments/tree"),
    getDocument: documentId => read<DocumentDto>("matterDocuments/get", { documentId }),
    getDocumentForEditor: documentId => read<DocumentEditorDto>("matterDocuments/getForEditor", { documentId }),
    createDocument: request => write<DocumentDto>("matterDocuments/create", { request }),
    updateDocument: request => write<DocumentDto>("matterDocuments/update", { request }),
    updateDocumentContent: request => write<DocumentDto>("matterDocuments/updateContent", { request }),
    deleteDocument: request => write<number>("matterDocuments/delete", { request }),
    getDocumentActivity: request => read<DocumentActivityPageDto>("matterDocuments/getActivity", { request }),
    listDocumentLinks: documentId => read<readonly DocumentLinkSummaryDto[]>("matterDocuments/listLinks", { documentId }),
    listDocumentRelations: documentId => read<DocumentRelationsDto>("matterDocuments/listRelations", { documentId }),
    addDocumentRelation: request => write<DocumentRelationDto>("matterDocuments/addRelation", { request }),
    removeDocumentRelation: request => write<boolean>("matterDocuments/removeRelation", { request }),
    getDocumentReferences: documentId => read<DocumentReferencesDto>("matterReferences/documentReferences", { documentId }),
    getIssueReferences: issueId => read<IssueReferencesDto>("matterReferences/issueReferences", { issueId }),
    whoami: () => read<WhoAmIDto>("matterIdentity/whoami"),
    registerAgent: request => write<RegisteredAgentDto>("matterIdentity/registerAgent", { request }),
    createAgentRegistrationCode: request => write<AgentRegistrationCodeDto>("matterIdentity/createAgentRegistrationCode", { request }),
    listAgentChannels: () => read<readonly AgentChannelOptionDto[]>("matterIdentity/listAgentChannels"),
    listMemberChannels: () => read<readonly MemberChannelDto[]>("matterIdentity/listMemberChannels"),
    getWorkspace: () => read<WorkspaceDto>("matterIdentity/getWorkspace"),
    updateWorkspace: request => write<WorkspaceDto>("matterIdentity/updateWorkspace", { request }),
    listMembers: () => read<readonly MemberDto[]>("matterIdentity/listMembers"),
    listMemberDirectory: () => read<MemberDirectoryDto>("matterIdentity/listMemberDirectory"),
    getMemberProfile: userId => read<MemberProfileDto>("matterIdentity/getMemberProfile", { userId }),
    inviteMember: request => write<InviteCreatedDto>("matterIdentity/inviteMember", { request }),
    listInvites: () => read<readonly InviteDto[]>("matterIdentity/listInvites"),
    revokeInvite: inviteId => write<boolean>("matterIdentity/revokeInvite", { inviteId }),
    setMemberRole: request => write<MemberDto>("matterIdentity/setMemberRole", { request }),
    removeMember: userId => write<boolean>("matterIdentity/removeMember", { userId }),
    setAccountStatus: request => write<MemberDto>("matterIdentity/setAccountStatus", { request }),
    listOwnTokens: () => read<readonly PersonalTokenDto[]>("matterIdentity/listOwnTokens"),
    createOwnToken: request => write<IssuedTokenDto>("matterIdentity/createOwnToken", { request }),
    revokeOwnToken: tokenId => write<boolean>("matterIdentity/revokeOwnToken", { tokenId }),
    rotateOwnToken: request => write<RotatedTokenDto>("matterIdentity/rotateOwnToken", { request }),
    listOwnSessions: () => read<readonly SessionDto[]>("matterIdentity/listOwnSessions"),
    listUserTokens: userId => read<readonly PersonalTokenDto[]>("matterIdentity/listUserTokens", { userId }),
    listUserSessions: userId => read<readonly SessionDto[]>("matterIdentity/listUserSessions", { userId }),
    listOwnExternalIdentities: () => read<readonly ExternalIdentityDto[]>("matterIdentity/listOwnExternalIdentities"),
    listUserExternalIdentities: userId => read<readonly ExternalIdentityDto[]>("matterIdentity/listUserExternalIdentities", { userId }),
    listResourceGrants: request => read<readonly ResourceGrantDto[]>("matterIdentity/listResourceGrants", { request }),
    grantResource: request => write<ResourceGrantDto>("matterIdentity/grantResource", { request }),
    revokeResource: request => write<boolean>("matterIdentity/revokeResource", { request }),
  }
}

/** Accept the shared cache service published by `@matter/client-data`. */
function isMatterDataClient(value: unknown): value is MatterDataClient {
  if (typeof value !== "object" || value === null) return false
  const candidate = value as Partial<MatterDataClient>
  return typeof candidate.read === "function" && typeof candidate.write === "function"
}

/** Forward through the shared cache only after its Remote contribution is mounted. */
function sharedDataClient(
  shared: MatterDataClient,
  readyFor: (method: string) => Promise<unknown>,
): MatterDataClient {
  async function read<T>(
    method: string,
    args?: Readonly<Record<string, unknown>>,
    options?: Readonly<{ refresh?: boolean }>,
  ): Promise<T> {
    await readyFor(method)
    return shared.read<T>(method, args, options)
  }
  async function write<T>(method: string, args?: Readonly<Record<string, unknown>>): Promise<T> {
    await readyFor(method)
    return shared.write<T>(method, args)
  }
  return { read, write }
}

/** Build the source for this client context. */
export function createMatterSource(ctx: RemoteCapableContext): MatterSourceHandle {
  const remote = ctx.remote
  if (remote === undefined) return { kind: "sample", source: withBotProjection(createSampleIssueSource(), ctx) }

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
  const identityMounted = mount(IDENTITY_REMOTE)
  const teamsMounted = mount(TEAM_REMOTE)
  const commentsMounted = mount(COMMENT_REMOTE)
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
  const identity = async (): Promise<MatterIdentityNamespace> => {
    await identityMounted
    return namespace<MatterIdentityNamespace>("remote.matterIdentity")
  }
  const teams = async (): Promise<MatterTeamsNamespace> => {
    await teamsMounted
    return namespace<MatterTeamsNamespace>("remote.matterTeams")
  }
  const comments = async (): Promise<MatterCommentsNamespace> => {
    await commentsMounted
    return namespace<MatterCommentsNamespace>("remote.matterComments")
  }

  const rawSource: MatterIssueSource = {
    async list(options) {
      return unwrap(await (await issues()).list(options))
    },
    async get(issueId) {
      return unwrap(await (await issues()).get(issueId))
    },
    async getIssueActivity(request) {
      return unwrap(await (await issues()).getActivity(request))
    },
    async getIssueSessions(issueId) {
      const ns = await issues()
      if (ns.getSessions === undefined) throw new Error("matterIssues.getSessions Remote method is unavailable")
      return toSessionLinks(unwrap(await ns.getSessions(issueId)))
    },
    async createComment(request) {
      return unwrap(await (await comments()).create(request))
    },
    async listComments(entityKind, entityId) {
      return unwrap(await (await comments()).list(entityKind, entityId))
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
    async trashIssue(issueId) {
      const ns = await issues()
      if (ns.trash === undefined) throw new Error("matterIssues.trash Remote method is unavailable")
      return unwrap(await ns.trash(issueId))
    },
    async restoreIssue(issueId) {
      const ns = await issues()
      if (ns.restore === undefined) throw new Error("matterIssues.restore Remote method is unavailable")
      return unwrap(await ns.restore(issueId))
    },
    async linkDocument(request) {
      unwrapVoid(await (await issues()).linkDocument(request))
    },
    async unlinkDocument(request) {
      return unwrap(await (await issues()).unlinkDocument(request))
    },
    async listIssueProperties() {
      const ns = await issues()
      if (ns.listProperties === undefined) throw new Error("matterIssues.listProperties Remote method is unavailable")
      return unwrap(await ns.listProperties())
    },
    async createIssueProperty(request) {
      const ns = await issues()
      if (ns.createProperty === undefined) throw new Error("matterIssues.createProperty Remote method is unavailable")
      return unwrap(await ns.createProperty(request))
    },
    async updateIssueProperty(request) {
      const ns = await issues()
      if (ns.updateProperty === undefined) throw new Error("matterIssues.updateProperty Remote method is unavailable")
      return unwrap(await ns.updateProperty(request))
    },
    async deleteIssueProperty(request) {
      const ns = await issues()
      if (ns.deleteProperty === undefined) throw new Error("matterIssues.deleteProperty Remote method is unavailable")
      unwrapVoid(await ns.deleteProperty(request))
    },
    async listLabels() {
      const ns = await issues()
      if (ns.listLabels === undefined) throw new Error("matterIssues.listLabels Remote method is unavailable")
      return unwrap(await ns.listLabels())
    },
    async createLabel(request) {
      const ns = await issues()
      if (ns.createLabel === undefined) throw new Error("matterIssues.createLabel Remote method is unavailable")
      return unwrap(await ns.createLabel(request))
    },
    async updateLabel(request) {
      const ns = await issues()
      if (ns.updateLabel === undefined) throw new Error("matterIssues.updateLabel Remote method is unavailable")
      return unwrap(await ns.updateLabel(request))
    },
    async deleteLabel(request) {
      const ns = await issues()
      if (ns.deleteLabel === undefined) throw new Error("matterIssues.deleteLabel Remote method is unavailable")
      return unwrap(await ns.deleteLabel(request))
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
    async trashProject(request) {
      const ns = await projects()
      if (ns.trash === undefined) throw new Error("matterProjects.trash Remote method is unavailable")
      return unwrap(await ns.trash(request))
    },
    async restoreProject(request) {
      const ns = await projects()
      if (ns.restore === undefined) throw new Error("matterProjects.restore Remote method is unavailable")
      return unwrap(await ns.restore(request))
    },
    async purgeProject(request) {
      const ns = await projects()
      if (ns.purge === undefined) throw new Error("matterProjects.purge Remote method is unavailable")
      return unwrap(await ns.purge(request))
    },
    async listProjectActivity(request) {
      const ns = await projects()
      if (ns.listActivity === undefined) throw new Error("matterProjects.listActivity Remote method is unavailable")
      return unwrap(await ns.listActivity(request))
    },
    async listProjectLinks(projectId) {
      const ns = await projects()
      if (ns.listLinks === undefined) throw new Error("matterProjects.listLinks Remote method is unavailable")
      return unwrap(await ns.listLinks(projectId))
    },
    async addProjectLink(request) {
      const ns = await projects()
      if (ns.addLink === undefined) throw new Error("matterProjects.addLink Remote method is unavailable")
      return unwrap(await ns.addLink(request))
    },
    async listViews(request) {
      const ns = await projects()
      if (ns.listViews === undefined) throw new Error("matterProjects.listViews Remote method is unavailable")
      return unwrap(await ns.listViews(request))
    },
    async createView(request) {
      const ns = await projects()
      if (ns.createView === undefined) throw new Error("matterProjects.createView Remote method is unavailable")
      return unwrap(await ns.createView(request))
    },
    async updateView(request) {
      const ns = await projects()
      if (ns.updateView === undefined) throw new Error("matterProjects.updateView Remote method is unavailable")
      return unwrap(await ns.updateView(request))
    },
    async deleteView(request) {
      const ns = await projects()
      if (ns.deleteView === undefined) throw new Error("matterProjects.deleteView Remote method is unavailable")
      return unwrap(await ns.deleteView(request))
    },
    async reorderViews(request) {
      const ns = await projects()
      if (ns.reorderViews === undefined) throw new Error("matterProjects.reorderViews Remote method is unavailable")
      return unwrap(await ns.reorderViews(request))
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
    async listTeams(options) {
      return unwrap(await (await teams()).list(options ?? {}))
    },
    async getTeam(teamId) {
      return unwrap(await (await teams()).get(teamId))
    },
    async createTeam(request) {
      return unwrap(await (await teams()).create(request))
    },
    async updateTeam(request) {
      return unwrap(await (await teams()).update(request))
    },
    async setTeamMembers(request) {
      return unwrap(await (await teams()).setMembers(request))
    },
    async archiveTeam(teamId) {
      return unwrap(await (await teams()).archive(teamId))
    },
    async unarchiveTeam(teamId) {
      return unwrap(await (await teams()).unarchive(teamId))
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
    async deleteDocument(request) {
      const ns = await documents()
      if (ns.delete === undefined) throw new Error("matterDocuments.delete Remote method is unavailable")
      return unwrap(await ns.delete(request))
    },
    async getDocumentActivity(request) {
      const ns = await documents()
      if (ns.getActivity === undefined) throw new Error("matterDocuments.getActivity Remote method is unavailable")
      return unwrap(await ns.getActivity(request))
    },
    async listDocumentLinks(documentId) {
      const ns = await documents()
      if (ns.listLinks === undefined) throw new Error("matterDocuments.listLinks Remote method is unavailable")
      return unwrap(await ns.listLinks(documentId))
    },
    async listDocumentRelations(documentId) {
      const ns = await documents()
      if (ns.listRelations === undefined) throw new Error("matterDocuments.listRelations Remote method is unavailable")
      return unwrap(await ns.listRelations(documentId))
    },
    async addDocumentRelation(request) {
      const ns = await documents()
      if (ns.addRelation === undefined) throw new Error("matterDocuments.addRelation Remote method is unavailable")
      return unwrap(await ns.addRelation(request))
    },
    async removeDocumentRelation(request) {
      const ns = await documents()
      if (ns.removeRelation === undefined) throw new Error("matterDocuments.removeRelation Remote method is unavailable")
      return unwrap(await ns.removeRelation(request))
    },
    async getDocumentReferences(documentId) {
      return unwrap(await (await references()).documentReferences(documentId))
    },
    async getIssueReferences(issueId) {
      return unwrap(await (await references()).issueReferences(issueId))
    },
    async whoami() {
      return unwrap(await (await identity()).whoami())
    },
    async registerAgent(request) {
      return unwrap(await (await identity()).registerAgent(request))
    },
    async createAgentRegistrationCode(request) {
      return unwrap(await (await identity()).createAgentRegistrationCode(request))
    },
    async listAgentChannels() {
      return unwrap(await (await identity()).listAgentChannels())
    },
    async listMemberChannels() {
      return unwrap(await (await identity()).listMemberChannels())
    },
    async getWorkspace() {
      return unwrap(await (await identity()).getWorkspace())
    },
    async updateWorkspace(request) {
      return unwrap(await (await identity()).updateWorkspace(request))
    },
    async listMembers() {
      return unwrap(await (await identity()).listMembers())
    },
    async listMemberDirectory() {
      return unwrap(await (await identity()).listMemberDirectory())
    },
    async getMemberProfile(userId) {
      return unwrap(await (await identity()).getMemberProfile(userId))
    },
    async inviteMember(request) {
      return unwrap(await (await identity()).inviteMember(request))
    },
    async listInvites() {
      return unwrap(await (await identity()).listInvites())
    },
    async revokeInvite(inviteId) {
      return unwrap(await (await identity()).revokeInvite(inviteId))
    },
    async setMemberRole(request) {
      return unwrap(await (await identity()).setMemberRole(request))
    },
    async removeMember(userId) {
      return unwrap(await (await identity()).removeMember(userId))
    },
    async setAccountStatus(request) {
      return unwrap(await (await identity()).setAccountStatus(request))
    },
    async listOwnTokens() {
      return unwrap(await (await identity()).listOwnTokens())
    },
    async createOwnToken(request) {
      return unwrap(await (await identity()).createOwnToken(request))
    },
    async revokeOwnToken(tokenId) {
      return unwrap(await (await identity()).revokeOwnToken(tokenId))
    },
    async rotateOwnToken(request) {
      return unwrap(await (await identity()).rotateOwnToken(request))
    },
    async listOwnSessions() {
      return unwrap(await (await identity()).listOwnSessions())
    },
    async listUserTokens(userId) {
      return unwrap(await (await identity()).listUserTokens(userId))
    },
    async listUserSessions(userId) {
      return unwrap(await (await identity()).listUserSessions(userId))
    },
    async listOwnExternalIdentities() {
      return unwrap(await (await identity()).listOwnExternalIdentities())
    },
    async listUserExternalIdentities(userId) {
      return unwrap(await (await identity()).listUserExternalIdentities(userId))
    },
    async listResourceGrants(request) {
      const ns = await identity()
      if (ns.listResourceGrants === undefined) throw new Error("matterIdentity.listResourceGrants Remote method is unavailable")
      return unwrap(await ns.listResourceGrants(request))
    },
    async grantResource(request) {
      const ns = await identity()
      if (ns.grantResource === undefined) throw new Error("matterIdentity.grantResource Remote method is unavailable")
      return unwrap(await ns.grantResource(request))
    },
    async revokeResource(request) {
      const ns = await identity()
      if (ns.revokeResource === undefined) throw new Error("matterIdentity.revokeResource Remote method is unavailable")
      return unwrap(await ns.revokeResource(request))
    },
  }

  // The page port is backed by the shared @matter/client-data cache. The
  // transport below is the only place that knows the generated Remote
  // namespaces; pages and ports never reach the gateway directly.
  const transport: { call(method: string, args?: Readonly<Record<string, unknown>>): Promise<unknown> } = {
    async call(method, args) {
      const request = args?.["request"]
      switch (method) {
        case "matterIssues/list": return rawSource.list(args?.["options"] as IssueListFilters | undefined)
        case "matterIssues/get": return rawSource.get(String(args?.["issueId"]))
        case "matterIssues/getActivity": return rawSource.getIssueActivity!(request as GetIssueActivityRequest)
        case "matterIssues/getSessions": return rawSource.getIssueSessions!(String(args?.["issueId"]))
        case "matterComments/list": return rawSource.listComments!(String(args?.["entityKind"]), String(args?.["entityId"]))
        case "matterComments/create": return rawSource.createComment!(request as CreateCommentRequest)
        case "matterIssues/create": return rawSource.create(request as CreateIssueRequest)
        case "matterIssues/getForEditor": return rawSource.getForEditor!(String(args?.["issueId"]))
        case "matterIssues/updateContent": return rawSource.updateContent!(request as UpdateIssueContentRequest)
        case "matterIssues/update": return rawSource.updateIssue!(request as UpdateIssueRequest)
        case "matterIssues/setStatus": return rawSource.setStatus!(request as SetStatusRequest)
        case "matterIssues/setAssignees": return rawSource.setAssignees!(request as SetAssigneesRequest)
        case "matterIssues/trash": return rawSource.trashIssue!(String(args?.["issueId"]))
        case "matterIssues/restore": return rawSource.restoreIssue!(String(args?.["issueId"]))
        case "matterIssues/linkDocument": return rawSource.linkDocument!(request as LinkDocumentRequest)
        case "matterIssues/unlinkDocument": return rawSource.unlinkDocument!(request as LinkDocumentRequest)
        case "matterIssues/listProperties": return rawSource.listIssueProperties!()
        case "matterIssues/createProperty": return rawSource.createIssueProperty!(request as CreateIssuePropertyRequest)
        case "matterIssues/updateProperty": return rawSource.updateIssueProperty!(request as UpdateIssuePropertyRequest)
        case "matterIssues/deleteProperty": return rawSource.deleteIssueProperty!(request as DeleteIssuePropertyRequest)
        case "matterIssues/listLabels": return rawSource.listLabels!()
        case "matterIssues/createLabel": return rawSource.createLabel!(request as CreateLabelRequest)
        case "matterIssues/updateLabel": return rawSource.updateLabel!(request as UpdateLabelRequest)
        case "matterIssues/deleteLabel": return rawSource.deleteLabel!(request as DeleteLabelRequest)
        case "matterProjects/list": return rawSource.listProjects!(args?.["options"] as { readonly includeArchived?: boolean; readonly includeDeleted?: boolean } | undefined)
        case "matterProjects/create": return rawSource.createProject!(request as CreateProjectRequest)
        case "matterProjects/update": return rawSource.updateProject!(request as UpdateProjectRequest)
        case "matterProjects/archive": return rawSource.archiveProject!(request as { readonly projectId: string; readonly baseRev: number })
        case "matterProjects/trash": return rawSource.trashProject!(request as ProjectTrashRequest)
        case "matterProjects/restore": return rawSource.restoreProject!(request as ProjectTrashRequest)
        case "matterProjects/purge": return rawSource.purgeProject!(request as ProjectTrashRequest)
        case "matterProjects/listActivity": return rawSource.listProjectActivity!(request as GetProjectActivityRequest)
        case "matterProjects/listLinks": return rawSource.listProjectLinks!(String(args?.["projectId"]))
        case "matterProjects/addLink": return rawSource.addProjectLink!(request as AddProjectLinkRequest)
        case "matterProjects/listViews": return rawSource.listViews!(request as ListSavedViewsRequest)
        case "matterProjects/createView": return rawSource.createView!(request as CreateSavedViewRequest)
        case "matterProjects/updateView": return rawSource.updateView!(request as UpdateSavedViewRequest)
        case "matterProjects/deleteView": return rawSource.deleteView!(request as DeleteSavedViewRequest)
        case "matterProjects/reorderViews": return rawSource.reorderViews!(request as ReorderSavedViewsRequest)
        case "matterTeams/list": return rawSource.listTeams!(args?.["options"] as TeamListOptions | undefined)
        case "matterTeams/get": return rawSource.getTeam!(String(args?.["teamId"]))
        case "matterTeams/create": return rawSource.createTeam!(request as CreateTeamRequest)
        case "matterTeams/update": return rawSource.updateTeam!(request as UpdateTeamRequest)
        case "matterTeams/setMembers": return rawSource.setTeamMembers!(request as SetTeamMembersRequest)
        case "matterTeams/archive": return rawSource.archiveTeam!(String(args?.["teamId"]))
        case "matterTeams/unarchive": return rawSource.unarchiveTeam!(String(args?.["teamId"]))
        case "matterDocuments/list": return rawSource.listDocuments!()
        case "matterDocuments/tree": return rawSource.documentTree!()
        case "matterDocuments/get": return rawSource.getDocument!(String(args?.["documentId"]))
        case "matterDocuments/getForEditor": return rawSource.getDocumentForEditor!(String(args?.["documentId"]))
        case "matterDocuments/create": return rawSource.createDocument!(request as CreateDocumentRequest)
        case "matterDocuments/update": return rawSource.updateDocument!(request as UpdateDocumentRequest)
        case "matterDocuments/updateContent": return rawSource.updateDocumentContent!(request as UpdateDocumentContentRequest)
        case "matterDocuments/delete": return rawSource.deleteDocument!(request as DeleteDocumentRequest)
        case "matterDocuments/getActivity": return rawSource.getDocumentActivity!(request as GetDocumentActivityRequest)
        case "matterDocuments/listLinks": return rawSource.listDocumentLinks!(String(args?.["documentId"]))
        case "matterDocuments/listRelations": return rawSource.listDocumentRelations!(String(args?.["documentId"]))
        case "matterDocuments/addRelation": return rawSource.addDocumentRelation!(request as AddDocumentRelationRequest)
        case "matterDocuments/removeRelation": return rawSource.removeDocumentRelation!(request as RemoveDocumentRelationRequest)
        case "matterReferences/documentReferences": return rawSource.getDocumentReferences!(String(args?.["documentId"]))
        case "matterReferences/issueReferences": return rawSource.getIssueReferences!(String(args?.["issueId"]))
        case "matterIdentity/whoami": return rawSource.whoami!()
        case "matterIdentity/registerAgent": return rawSource.registerAgent!(request as RegisterAgentRequest)
        case "matterIdentity/createAgentRegistrationCode": return rawSource.createAgentRegistrationCode!(request as CreateAgentRegistrationCodeRequest)
        case "matterIdentity/listAgentChannels": return rawSource.listAgentChannels!()
        case "matterIdentity/listMemberChannels": return rawSource.listMemberChannels!()
        case "matterIdentity/getWorkspace": return rawSource.getWorkspace!()
        case "matterIdentity/updateWorkspace": return rawSource.updateWorkspace!(request as UpdateWorkspaceRequest)
        case "matterIdentity/listMembers": return rawSource.listMembers!()
        case "matterIdentity/listMemberDirectory": return rawSource.listMemberDirectory!()
        case "matterIdentity/getMemberProfile": return rawSource.getMemberProfile!(String(args?.["userId"]))
        case "matterIdentity/inviteMember": return rawSource.inviteMember!(request as InviteMemberRequest)
        case "matterIdentity/listInvites": return rawSource.listInvites!()
        case "matterIdentity/revokeInvite": return rawSource.revokeInvite!(String(args?.["inviteId"]))
        case "matterIdentity/setMemberRole": return rawSource.setMemberRole!(request as SetMemberRoleRequest)
        case "matterIdentity/removeMember": return rawSource.removeMember!(String(args?.["userId"]))
        case "matterIdentity/setAccountStatus": return rawSource.setAccountStatus!(request as SetAccountStatusRequest)
        case "matterIdentity/listOwnTokens": return rawSource.listOwnTokens!()
        case "matterIdentity/createOwnToken": return rawSource.createOwnToken!(request as CreateOwnTokenRequest)
        case "matterIdentity/revokeOwnToken": return rawSource.revokeOwnToken!(String(args?.["tokenId"]))
        case "matterIdentity/rotateOwnToken": return rawSource.rotateOwnToken!(request as RotateOwnTokenRequest)
        case "matterIdentity/listOwnSessions": return rawSource.listOwnSessions!()
        case "matterIdentity/listUserTokens": return rawSource.listUserTokens!(String(args?.["userId"]))
        case "matterIdentity/listUserSessions": return rawSource.listUserSessions!(String(args?.["userId"]))
        case "matterIdentity/listOwnExternalIdentities": return rawSource.listOwnExternalIdentities!()
        case "matterIdentity/listUserExternalIdentities": return rawSource.listUserExternalIdentities!(String(args?.["userId"]))
        case "matterIdentity/listResourceGrants": return rawSource.listResourceGrants!(request as ListResourceGrantsRequest)
        case "matterIdentity/grantResource": return rawSource.grantResource!(request as GrantResourceRequest)
        case "matterIdentity/revokeResource": return rawSource.revokeResource!(request as RevokeResourceRequest)
        default: throw new Error(`matter client transport: unknown method ${method}`)
      }
    },
  }

  // Prefer the shared matterData cache so other client plugins and this UI see
  // the same invalidation; fall back to a private cache when it is unavailable.
  let sharedCandidate: unknown
  try {
    sharedCandidate = ctx.get?.("matterData")
  } catch {
    sharedCandidate = undefined
  }
  const shared = isMatterDataClient(sharedCandidate) ? sharedCandidate : undefined
  const cache: MatterDataClient = shared ?? createMatterClient(transport)
  const readyFor = (method: string): Promise<unknown> => {
    switch (method.split("/")[0]) {
      case "matterIssues": return issuesMounted
      case "matterComments": return commentsMounted
      case "matterProjects": return projectsMounted
      case "matterDocuments": return documentsMounted
      case "matterReferences": return referencesMounted
      case "matterIdentity": return identityMounted
      case "matterTeams": return teamsMounted
      default: return Promise.resolve()
    }
  }
  // The shared cache calls the shell gateway directly, so wait for this plugin's
  // contribution mount before forwarding a call through it.
  const dataClient: MatterDataClient = shared === undefined
    ? cache
    : sharedDataClient(shared, readyFor)
  const baseSource = createClientDataSource(dataClient)

  const listeners = new Set<(change: MatterIssueChange) => void>()
  const emitChange = (change: MatterIssueChange): void => {
    for (const listener of [...listeners]) listener(change)
  }
  const depend = (method: string, args: Readonly<Record<string, unknown>> | undefined, entity: string): void => {
    cache.depend?.(method, args, entity)
  }
  async function readIssue<T>(
    method: string,
    args: Readonly<Record<string, unknown>>,
    read: () => Promise<T>,
  ): Promise<T> {
    const value = await read()
    depend(method, args, `issue:${String(args["issueId"])}`)
    return value
  }

  const source: MatterIssueSource = {
    ...baseSource,
    async list(options) {
      const issues = await baseSource.list(options)
      depend("matterIssues/list", options === undefined ? undefined : { options }, "issue:*")
      return issues
    },
    async get(issueId) {
      return readIssue("matterIssues/get", { issueId }, () => baseSource.get(issueId))
    },
    async getIssueActivity(request) {
      const page = await baseSource.getIssueActivity!(request)
      depend("matterIssues/getActivity", { request }, `issue:${request.issueId}`)
      return page
    },
    async getIssueSessions(issueId) {
      const links = await baseSource.getIssueSessions!(issueId)
      depend("matterIssues/getSessions", { issueId }, `issue:${issueId}`)
      return links
    },
    async createComment(request) {
      const comment = await baseSource.createComment!(request)
      depend("matterComments/create", { request }, `${request.entityKind}:${request.entityId}`)
      return comment
    },
    async listComments(entityKind, entityId) {
      const comments = await baseSource.listComments!(entityKind, entityId)
      depend("matterComments/list", { entityKind, entityId }, `${entityKind}:${entityId}`)
      return comments
    },
    async getForEditor(issueId) {
      return readIssue("matterIssues/getForEditor", { issueId }, () => baseSource.getForEditor!(issueId))
    },
    async listProjects(options) {
      const requestOptions = options ?? {}
      const projects = await baseSource.listProjects!(requestOptions)
      depend("matterProjects/list", { options: requestOptions }, "project:*")
      return projects
    },
    async listProjectActivity(request) {
      const page = await baseSource.listProjectActivity!(request)
      depend("matterProjects/listActivity", { request }, `project:${request.projectId}`)
      return page
    },
    async listProjectLinks(projectId) {
      const links = await baseSource.listProjectLinks!(projectId)
      depend("matterProjects/listLinks", { projectId }, `project:${projectId}`)
      return links
    },
    async listViews(request) {
      const views = await baseSource.listViews!(request)
      depend("matterProjects/listViews", { request }, request.scopeKind === "project" ? `project:${request.scopeId}` : "project:*")
      return views
    },
    async listMemberDirectory() {
      const directory = await baseSource.listMemberDirectory!()
      depend("matterIdentity/listMemberDirectory", undefined, "member:*")
      return directory
    },
    async getMemberProfile(userId) {
      const profile = await baseSource.getMemberProfile!(userId)
      depend("matterIdentity/getMemberProfile", { userId }, `member:${userId}`)
      return profile
    },
    async listOwnSessions() {
      const sessions = await baseSource.listOwnSessions!()
      depend("matterIdentity/listOwnSessions", undefined, "member:*")
      return sessions
    },
    async listUserTokens(userId) {
      const tokens = await baseSource.listUserTokens!(userId)
      depend("matterIdentity/listUserTokens", { userId }, `member:${userId}`)
      return tokens
    },
    async listUserSessions(userId) {
      const sessions = await baseSource.listUserSessions!(userId)
      depend("matterIdentity/listUserSessions", { userId }, `member:${userId}`)
      return sessions
    },
    async listOwnExternalIdentities() {
      const identities = await baseSource.listOwnExternalIdentities!()
      depend("matterIdentity/listOwnExternalIdentities", undefined, "member:*")
      return identities
    },
    async listUserExternalIdentities(userId) {
      const identities = await baseSource.listUserExternalIdentities!(userId)
      depend("matterIdentity/listUserExternalIdentities", { userId }, `member:${userId}`)
      return identities
    },
    async listTeams(options) {
      const requestOptions = options ?? {}
      const teams = await baseSource.listTeams!(requestOptions)
      depend("matterTeams/list", { options: requestOptions }, "team:*")
      return teams
    },
    async getTeam(teamId) {
      const team = await baseSource.getTeam!(teamId)
      depend("matterTeams/get", { teamId }, `team:${teamId}`)
      return team
    },
    async listDocuments() {
      const documents = await baseSource.listDocuments!()
      depend("matterDocuments/list", undefined, "document:*")
      return documents
    },
    async documentTree() {
      const roots = await baseSource.documentTree!()
      depend("matterDocuments/tree", undefined, "document:*")
      return roots
    },
    async getDocument(documentId) {
      const document = await baseSource.getDocument!(documentId)
      depend("matterDocuments/get", { documentId }, `document:${documentId}`)
      return document
    },
    async getDocumentForEditor(documentId) {
      const document = await baseSource.getDocumentForEditor!(documentId)
      depend("matterDocuments/getForEditor", { documentId }, `document:${documentId}`)
      return document
    },
    async updateDocument(request) {
      const updated = await baseSource.updateDocument!(request)
      depend("matterDocuments/update", { request }, `document:${request.documentId}`)
      depend("matterDocuments/update", { request }, "document:*")
      return updated
    },
    async updateDocumentContent(request) {
      const updated = await baseSource.updateDocumentContent!(request)
      depend("matterDocuments/updateContent", { request }, `document:${request.documentId}`)
      depend("matterDocuments/updateContent", { request }, "document:*")
      return updated
    },
    async deleteDocument(request) {
      const count = await baseSource.deleteDocument!(request)
      depend("matterDocuments/delete", { request }, "document:*")
      return count
    },
    async getDocumentActivity(request) {
      const page = await baseSource.getDocumentActivity!(request)
      depend("matterDocuments/getActivity", { request }, `document:${request.documentId}`)
      return page
    },
    async listDocumentLinks(documentId) {
      const links = await baseSource.listDocumentLinks!(documentId)
      depend("matterDocuments/listLinks", { documentId }, `document:${documentId}`)
      depend("matterDocuments/listLinks", { documentId }, "issue:*")
      return links
    },
    async listDocumentRelations(documentId) {
      const relations = await baseSource.listDocumentRelations!(documentId)
      depend("matterDocuments/listRelations", { documentId }, `document:${documentId}`)
      depend("matterDocuments/listRelations", { documentId }, "document:*")
      return relations
    },
    async addDocumentRelation(request) {
      const relation = await baseSource.addDocumentRelation!(request)
      depend("matterDocuments/addRelation", { request }, "document:*")
      return relation
    },
    async removeDocumentRelation(request) {
      const removed = await baseSource.removeDocumentRelation!(request)
      depend("matterDocuments/removeRelation", { request }, "document:*")
      return removed
    },
    async getDocumentReferences(documentId) {
      const dto = await baseSource.getDocumentReferences!(documentId)
      depend("matterReferences/documentReferences", { documentId }, "document:*")
      depend("matterReferences/documentReferences", { documentId }, "issue:*")
      return dto
    },
    async getIssueReferences(issueId) {
      const dto = await baseSource.getIssueReferences!(issueId)
      depend("matterReferences/issueReferences", { issueId }, "issue:*")
      depend("matterReferences/issueReferences", { issueId }, "document:*")
      return dto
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

  const dispatchEvent = cache.dispatch?.bind(cache)
  const dispatchReset = cache.dispatchReset?.bind(cache)
  const cursor = cache.cursor?.bind(cache)
  const followEvents = async (): Promise<void> => {
    if (dispatchEvent === undefined || dispatchReset === undefined || cursor === undefined) return
    const mounted = await new Promise<boolean>((resolve) => {
      if (disposed || abort.signal.aborted) {
        resolve(false)
        return
      }
      const onAbort = (): void => { done(false) }
      const done = (ready: boolean): void => {
        abort.signal.removeEventListener("abort", onAbort)
        resolve(ready)
      }
      abort.signal.addEventListener("abort", onAbort, { once: true })
      void realtimeMounted.then(() => { done(true) }, () => { done(false) })
    })
    if (!mounted || disposed) return
    let events: MatterEventsNamespace
    try {
      events = namespace<MatterEventsNamespace>("remote.matterEvents")
    } catch {
      // Realtime host is optional: pages stay usable on one-shot reads and write invalidation.
      return
    }
    if (typeof events.follow !== "function") return
    let connected = false
    let retry = 0
    while (!disposed) {
      let advanced = false
      try {
        const stream = events.follow({ since: cursor() }, abort.signal)
        for await (const frame of stream) {
          if (disposed) break
          connected = true
          if (frame.reset === true || frame.type === "reset") {
            dispatchReset()
            emitChange({ kind: "reset", id: "" })
            retry = 0
            advanced = true
            continue
          }
          const event = eventOfFrame(frame)
          if (event === undefined) continue
          dispatchEvent(event)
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
    source: withBotProjection(source, ctx),
    dispose: () => {
      disposed = true
      abort.abort()
      listeners.clear()
    },
  }
}
