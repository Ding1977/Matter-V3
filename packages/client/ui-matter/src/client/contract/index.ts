/**
 * Client contract for Matter's right-sidebar tabs: what a read source provides,
 * the navigation vocabulary the views share, and the tab information the bodies
 * read from the shell.
 *
 * No React and no host imports: domain and views both depend on this file.
 *
 * @module @matter/ui-matter/client/contract
 */

import type {
  CreateIssuePropertyRequest,
  CreateIssueRequest,
  CreateLabelRequest,
  DeleteIssuePropertyRequest,
  DeleteLabelRequest,
  GetIssueActivityRequest,
  IssueActivityItemDto,
  IssueActivityPageDto,
  IssueCustomValue,
  IssueDetailDto,
  IssueDto,
  IssueEditorDto,
  IssueLinkDto,
  IssueListFilters,
  IssuePropertyDto,
  IssuePropertyType,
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
  ProjectActivityItemDto,
  ProjectActivityPageDto,
  ProjectDto,
  ProjectExternalLinkDto,
  ProjectMilestoneDto,
  ProjectMilestoneEditorDto,
  ProjectProgressDto,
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
import type {
  DocumentReferencesDto,
  DocumentReferencesAvailableDto,
  IssueReferencesDto,
  IssueReferencesAvailableDto,
} from "@matter/references-controller/types"
import type {
  CreateTeamRequest,
  SetTeamMembersRequest,
  TeamDto,
  TeamListOptions,
  TeamMemberDto,
  TeamMemberInputDto,
  UpdateTeamRequest,
} from "@matter/team-controller/types"
import type { CommentDto, CreateCommentRequest } from "@matter/comment-controller/types"
import type { SavedViewConfig } from "@matter/saved-view"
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
  MemberActivityItemDto,
  MemberChannelDto,
  MemberDirectoryDto,
  MemberDirectoryEntryDto,
  MemberDto,
  MemberProfileDto,
  MemberWorkerDto,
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

export type {
  SavedViewConfig,
  CommentDto,
  CreateCommentRequest,
  DocumentReferencesAvailableDto,
  DocumentReferencesDto,
  IssueReferencesAvailableDto,
  IssueReferencesDto,

  AgentChannelOptionDto,
  AgentRegistrationCodeDto,
  CreateAgentRegistrationCodeRequest,
  CreateOwnTokenRequest,
  ExternalIdentityDto,
  AddDocumentRelationRequest,
  AddProjectLinkRequest,
  CreateDocumentRequest,
  CreateTeamRequest,
  CreateIssuePropertyRequest,
  CreateIssueRequest,
  CreateLabelRequest,
  CreateMilestoneRequest,
  CreateProjectRequest,
  CreateProjectUpdateRequest,
  CreateSavedViewRequest,
  DeleteDocumentRequest,
  DeleteIssuePropertyRequest,
  DeleteLabelRequest,
  DeleteMilestoneRequest,
  DeleteProjectUpdateRequest,
  DeleteSavedViewRequest,
  DocumentActivityPageDto,
  DocumentLinkSummaryDto,
  DocumentDto,
  DocumentEditorDto,
  DocumentRelationDto,
  DocumentRelationsDto,
  DocumentTreeNodeDto,
  GetDocumentActivityRequest,
  GetIssueActivityRequest,
  IssueActivityItemDto,
  IssueActivityPageDto,
  GrantResourceRequest,
  InviteCreatedDto,
  InviteDto,
  InviteMemberRequest,
  IssuedTokenDto,
  ListResourceGrantsRequest,
  ResourceGrantDto,
  RevokeResourceRequest,
  MemberActivityItemDto,
  MemberChannelDto,
  MemberDirectoryDto,
  MemberDirectoryEntryDto,
  MemberDto,
  MemberProfileDto,
  MemberWorkerDto,
  PersonalTokenDto,
  RegisterAgentRequest,
  RegisteredAgentDto,
  RemoveDocumentRelationRequest,
  RotatedTokenDto,
  RotateOwnTokenRequest,
  SessionDto,
  SetAccountStatusRequest,
  SetMemberRoleRequest,
  UpdateWorkspaceRequest,
  WhoAmIDto,
  WorkspaceDto,
  IssueCustomValue,
  IssueDetailDto,
  IssueDto,
  IssueEditorDto,
  IssueLinkDto,
  IssueListFilters,
  IssuePropertyDto,
  IssuePropertyType,
  LabelDto,
  LinkDocumentRequest,
  ListSavedViewsRequest,
  GetProjectActivityRequest,
  ProjectActivityItemDto,
  ProjectActivityPageDto,
  ProjectDto,
  ProjectExternalLinkDto,
  ProjectMilestoneDto,
  ProjectMilestoneEditorDto,
  ProjectProgressDto,
  ProjectTrashRequest,
  ProjectUpdateDto,
  ProjectUpdateEditorDto,
  ReorderMilestonesRequest,
  ReorderSavedViewsRequest,
  SavedViewDto,
  SetAssigneesRequest,
  SetProjectMembersRequest,
  SetStatusRequest,
  SetTeamMembersRequest,
  TeamDto,
  TeamListOptions,
  TeamMemberDto,
  TeamMemberInputDto,
  UnarchiveProjectRequest,
  UpdateMilestoneContentRequest,
  UpdateMilestoneRequest,
  UpdateDocumentContentRequest,
  UpdateDocumentRequest,
  UpdateIssueContentRequest,
  UpdateIssuePropertyRequest,
  UpdateIssueRequest,
  UpdateLabelRequest,
  UpdateProjectRequest,
  UpdateProjectUpdateRequest,
  UpdateSavedViewRequest,
  UpdateTeamRequest,
}

/** One read-only Bot projection row from the host BotRegistry (Matter stores no Bot rows). */
export interface BotSummaryDto {
  /** Stable Bot id owned by the Bot registry. */
  readonly id: string
  /** Display name. */
  readonly name: string
  /** Optional avatar identifier or color; missing means initials. */
  readonly avatar?: string | null
  /** Optional avatar color; missing means initials. */
  readonly avatarColor?: string
  /** Short purpose text (first SOUL paragraph), when the projection exposes it. */
  readonly purpose?: string
  /** Running agent or agent preset display name. */
  readonly agent?: string
  /** Launch model id. */
  readonly model?: string
  /** Permission preset name; Matter shows the raw value without translating enum names. */
  readonly permissionMode?: string
  /** Home session bound to this Bot, when one exists. */
  readonly homeSessionId?: string
  /** Bot home directory summary, when the projection exposes it. */
  readonly homeDir?: string
  /** Channel name associated with this Bot, when mapped. */
  readonly channelName?: string
  /** Channel id associated with this Bot, when mapped. */
  readonly channelId?: string
  /** Who-can-ask allowlist count, when exposed by the projection. */
  readonly whoCanAskCount?: number
  /** Own skills count, when exposed by the projection. */
  readonly skillsCount?: number
  /** Newest activity instant, when exposed by the projection. */
  readonly lastActiveAt?: number
  /** Whether the Bot is paused, when the projection exposes it. */
  readonly paused?: boolean
  /** Optional raw registry status text. */
  readonly status?: string
}

/** One read-only Bot detail projection; missing fields hide their UI section. */
export interface BotDetailDto extends BotSummaryDto {
  /** Agent preset id. */
  readonly agentPreset?: string
  /** Launch model and options snapshot. */
  readonly launch?: { readonly model?: string; readonly options?: Readonly<Record<string, unknown>> }
  /** Truncated SOUL preview; full editing stays in DSH. */
  readonly soulPreview?: string
  /** Memory topic file count. */
  readonly memoryTopicCount?: number
  /** Skill entries exposed by the Bot registry. */
  readonly skills?: readonly { readonly name: string; readonly source: string }[]
  /** Who-can-ask entries already filtered by the Bot plugin. */
  readonly whoCanAsk?: readonly { readonly kind: string; readonly name: string }[]
  /** Number of shares, when exposed. */
  readonly sharesCount?: number
}

/** Session-link role from the session_link contract. */
export type SessionLinkRole = "primary" | "participant" | "author" | "reviewer" | "observer"

/** One session linked to a work item (summary only; transcript stays in DSH). */
export interface SessionLinkDto {
  /** DSH session id. */
  readonly sessionId: string
  /** Relationship role. */
  readonly role: SessionLinkRole
  /** Display title, when the session projection provides one. */
  readonly title?: string
  /** Runtime provider family reported by the worker (dsh, opencode, ...). */
  readonly provider?: string
  /** Worker identity that executed the session. */
  readonly workerId?: string
  /** Agent Channel handoff that reported this session link. */
  readonly handoffId?: string
  /** Work item id linked to this session. */
  readonly issueId?: string
  /** Link creation instant. */
  readonly createdAt?: number
}

/** One session-scoped review entry; address points at the official DSH review tab. */
export interface SessionReviewDto {
  /** DSH resource address, for example dsh-resource://changes-review/session/<id>/<seq>/<turn>. */
  readonly address: string
  /** Turn/change title. */
  readonly title?: string
  /** Number of changed files. */
  readonly files: number
  /** Added line count when known. */
  readonly additions?: number
  /** Deleted line count when known. */
  readonly deletions?: number
}

/** One task in a session timeline projection. */
export interface SessionTimelineTaskDto {
  /** Stable task id. */
  readonly id: string
  /** Task title. */
  readonly title: string
  /** pending / active / done / blocked (unknown values stay visible). */
  readonly status: string
  /** Optional note/progress text. */
  readonly note?: string
  /** Optional nested tasks. */
  readonly children?: readonly SessionTimelineTaskDto[]
}

/** Session task timeline summary (projection snapshot, not a copied transcript). */
export interface SessionTimelineDto {
  /** Task tree in display order. */
  readonly tasks: readonly SessionTimelineTaskDto[]
  /** Last update instant. */
  readonly updatedAt?: number
}

/** Reads the work-item screens consume. */
export interface MatterIssueSource {
  /** Work items of the workspace, optionally filtered by project and/or milestone. */
  list(options?: IssueListFilters): Promise<readonly IssueDto[]>
  /** One work item with its assignees and document links. */
  get(issueId: string): Promise<IssueDetailDto>
  /** Create one work item from the create dialog. */
  create(request: CreateIssueRequest): Promise<IssueDto>
  /** Read one issue's normalized activity page, newest first. */
  getIssueActivity?(request: GetIssueActivityRequest): Promise<IssueActivityPageDto>
  /** Create one Markdown comment on an issue, project or document. */
  createComment?(request: CreateCommentRequest): Promise<CommentDto>
  /** List one entity's live comments in creation order. */
  listComments?(entityKind: string, entityId: string): Promise<readonly CommentDto[]>
  /** Move one work item to Trash (soft delete). */
  trashIssue?(issueId: string): Promise<IssueDto>
  /** Restore one work item from Trash. */
  restoreIssue?(issueId: string): Promise<IssueDto>
  /** Read the editable block tree and its content revision. */
  getForEditor?(issueId: string): Promise<IssueEditorDto>
  /** Workspace custom work-item properties in creation order. */
  listIssueProperties?(): Promise<readonly IssuePropertyDto[]>
  /** Create one workspace custom work-item property. */
  createIssueProperty?(request: CreateIssuePropertyRequest): Promise<IssuePropertyDto>
  /** Update one workspace custom work-item property's type and options. */
  updateIssueProperty?(request: UpdateIssuePropertyRequest): Promise<IssuePropertyDto>
  /** Delete one workspace custom work-item property and its values. */
  deleteIssueProperty?(request: DeleteIssuePropertyRequest): Promise<void>
  /** Workspace custom labels, including archived rows for historical colors. */
  listLabels?(): Promise<readonly LabelDto[]>
  /** Create one workspace custom label. */
  createLabel?(request: CreateLabelRequest): Promise<LabelDto>
  /** Recolor one active workspace custom label. */
  updateLabel?(request: UpdateLabelRequest): Promise<LabelDto>
  /** Archive one workspace custom label; values already on issues stay. */
  deleteLabel?(request: DeleteLabelRequest): Promise<LabelDto>
  /** Replace the body through exactly one content channel. */
  updateContent?(request: UpdateIssueContentRequest): Promise<IssueDto>
  /** Update metadata fields under the issue revision check. */
  updateIssue?(request: UpdateIssueRequest): Promise<IssueDto>
  /** Change status under the issue revision check. */
  setStatus?(request: SetStatusRequest): Promise<IssueDto>
  /** Replace the assignee set; the returned ids are the canonical assignees. */
  setAssignees?(request: SetAssigneesRequest): Promise<readonly string[]>
  /** Projects of the workspace; archived and trashed rows are hidden unless requested. */
  listProjects?(options?: { readonly includeArchived?: boolean; readonly includeDeleted?: boolean }): Promise<readonly ProjectDto[]>
  /** Create one project and its overview document; the key is derived when omitted. */
  createProject?(request: CreateProjectRequest): Promise<ProjectDto>
  /** Update a project's metadata under its revision check. */
  updateProject?(request: UpdateProjectRequest): Promise<ProjectDto>
  /** Replace a project's roster under its revision check. */
  setProjectMembers?(request: SetProjectMembersRequest): Promise<ProjectDto>
  /** Archive a project; workflow status is preserved. */
  archiveProject?(request: { readonly projectId: string; readonly baseRev: number }): Promise<ProjectDto>
  /** Restore an archived project. */
  unarchiveProject?(request: UnarchiveProjectRequest): Promise<ProjectDto>
  /** Move one project to the trash; archive and workflow status stay. */
  trashProject?(request: ProjectTrashRequest): Promise<ProjectDto>
  /** Restore one trashed project. */
  restoreProject?(request: ProjectTrashRequest): Promise<ProjectDto>
  /** Permanently purge one trashed project with no remaining live children. */
  purgeProject?(request: ProjectTrashRequest): Promise<ProjectDto>
  /** Read one project's local activity page, newest first. */
  listProjectActivity?(request: GetProjectActivityRequest): Promise<ProjectActivityPageDto>
  /** List one project's external resource links. */
  listProjectLinks?(projectId: string): Promise<readonly ProjectExternalLinkDto[]>
  /** Add one manual external resource link to a project. */
  addProjectLink?(request: AddProjectLinkRequest): Promise<ProjectExternalLinkDto>
  /** Open the DSH workspace hub, optionally focusing one DSH workspace id. */
  openWorkspaceHub?(workspaceId?: string): void
  /** Saved views of one scope; project scope is active in v1. */
  listViews?(request: ListSavedViewsRequest): Promise<readonly SavedViewDto[]>
  /** Create one saved view inside a scope. */
  createView?(request: CreateSavedViewRequest): Promise<SavedViewDto>
  /** Update one saved view under its revision check. */
  updateView?(request: UpdateSavedViewRequest): Promise<SavedViewDto>
  /** Soft-delete one saved view. */
  deleteView?(request: DeleteSavedViewRequest): Promise<SavedViewDto>
  /** Reorder every live saved view in one scope. */
  reorderViews?(request: ReorderSavedViewsRequest): Promise<readonly SavedViewDto[]>
  /** Live milestones of one project in manual order with derived progress/state. */
  listMilestones?(projectId: string): Promise<readonly ProjectMilestoneDto[]>
  /** Read one milestone's editable description. */
  getMilestoneForEditor?(milestoneId: string): Promise<ProjectMilestoneEditorDto>
  /** Create one milestone in a project. */
  createMilestone?(request: CreateMilestoneRequest): Promise<ProjectMilestoneDto>
  /** Update milestone title or target date under baseRev. */
  updateMilestone?(request: UpdateMilestoneRequest): Promise<ProjectMilestoneDto>
  /** Replace milestone description under baseContentRev. */
  updateMilestoneContent?(request: UpdateMilestoneContentRequest): Promise<ProjectMilestoneDto>
  /** Delete a milestone and clear linked work items. */
  deleteMilestone?(request: DeleteMilestoneRequest): Promise<ProjectMilestoneDto>
  /** Reorder all live milestones in one project. */
  reorderMilestones?(request: ReorderMilestonesRequest): Promise<readonly ProjectMilestoneDto[]>
  /** Live progress updates of one project, newest first with frozen snapshots. */
  listUpdates?(projectId: string): Promise<readonly ProjectUpdateDto[]>
  /** Read one update's editable description. */
  getUpdateForEditor?(updateId: string): Promise<ProjectUpdateEditorDto>
  /** Publish one progress update; the host freezes the progress snapshot. */
  createUpdate?(request: CreateProjectUpdateRequest): Promise<ProjectUpdateDto>
  /** Edit an update's health/body without changing its frozen snapshot. */
  updateUpdate?(request: UpdateProjectUpdateRequest): Promise<ProjectUpdateDto>
  /** Soft-delete one update. */
  deleteUpdate?(request: DeleteProjectUpdateRequest): Promise<ProjectUpdateDto>
  /** All documents of the workspace as a flat list. */
  listDocuments?(): Promise<readonly DocumentDto[]>
  /** Root nodes of the workspace document tree. */
  documentTree?(): Promise<readonly DocumentTreeNodeDto[]>
  /** One document, including its Markdown projection when stored. */
  getDocument?(documentId: string): Promise<DocumentDto>
  /** Read a document's Markdown and block content for display. */
  getDocumentForEditor?(documentId: string): Promise<DocumentEditorDto>
  /** Create one folder or document. */
  createDocument?(request: CreateDocumentRequest): Promise<DocumentDto>
  /** Update document metadata under its revision check. */
  updateDocument?(request: UpdateDocumentRequest): Promise<DocumentDto>
  /** Replace document body through exactly one content channel. */
  updateDocumentContent?(request: UpdateDocumentContentRequest): Promise<DocumentDto>
  /** Read one document's local activity newest first. */
  getDocumentActivity?(request: GetDocumentActivityRequest): Promise<DocumentActivityPageDto>
  /** List the work items linked to one document, with summaries. */
  listDocumentLinks?(documentId: string): Promise<readonly DocumentLinkSummaryDto[]>
  /** Unified relations of one document: documents, work items, project and source. */
  listDocumentRelations?(documentId: string): Promise<DocumentRelationsDto>
  /** Add one explicit document-to-document relation. */
  addDocumentRelation?(request: AddDocumentRelationRequest): Promise<DocumentRelationDto>
  /** Remove one explicit document-to-document relation. */
  removeDocumentRelation?(request: RemoveDocumentRelationRequest): Promise<boolean>
  /** Explicit resource grants on one resource (owner/admin). */
  listResourceGrants?(request: ListResourceGrantsRequest): Promise<readonly ResourceGrantDto[]>
  /** Grant one member access to a private resource (owner/admin). */
  grantResource?(request: GrantResourceRequest): Promise<ResourceGrantDto>
  /** Revoke one member's explicit grant (owner/admin). */
  revokeResource?(request: RevokeResourceRequest): Promise<boolean>
  /** Soft-delete one document and return how many nodes were removed. */
  deleteDocument?(request: DeleteDocumentRequest): Promise<number>
  /** Attach a document to a work item under one link role. */
  linkDocument?(request: LinkDocumentRequest): Promise<void>
  /** Detach a document link; resolves whether a link was removed. */
  unlinkDocument?(request: LinkDocumentRequest): Promise<boolean>
  /** Sessions linked to one work item (session_link projection). */
  getIssueSessions?(issueId: string): Promise<readonly SessionLinkDto[]>
  /** Review entries for one linked session. */
  getSessionReviews?(sessionId: string): Promise<readonly SessionReviewDto[]>
  /** Task timeline for one linked session. */
  getSessionTimeline?(sessionId: string): Promise<SessionTimelineDto | undefined>
  /** Open a session-scoped DSH resource tab (changes-review on the real host). */
  openSessionResource?(address: string): void
  /** Read-only projected body and citations of one document as the current reader. */
  getDocumentReferences?(documentId: string): Promise<DocumentReferencesDto>
  /** Read-only projected body and citations of one work item as the current reader. */
  getIssueReferences?(issueId: string): Promise<IssueReferencesDto>
  /** Current caller identity and token scopes. */
  whoami?(): Promise<WhoAmIDto>
  /** Register one Agent member with minimal token and channel participation. */
  registerAgent?(request: RegisterAgentRequest): Promise<RegisteredAgentDto>
  /** Channels visible to the caller for onboarding Agents. */
  createAgentRegistrationCode?(request: CreateAgentRegistrationCodeRequest): Promise<AgentRegistrationCodeDto>
  listAgentChannels?(): Promise<readonly AgentChannelOptionDto[]>
  /** Member-to-channel participation rows for member badges. */
  listMemberChannels?(): Promise<readonly MemberChannelDto[]>
  /** Workspace (organization) profile readable by every member. */
  getWorkspace?(): Promise<WorkspaceDto>
  /** Update the workspace (organization) name and/or description. */
  updateWorkspace?(request: UpdateWorkspaceRequest): Promise<WorkspaceDto>
  /** Workspace members with account fields joined. */
  listMembers?(): Promise<readonly MemberDto[]>
  /** Aggregated member directory with joined time, activity, presence and capability hints. */
  listMemberDirectory?(): Promise<MemberDirectoryDto>
  /** Aggregated member detail with permission-scoped fields and safe activity slice. */
  getMemberProfile?(userId: string): Promise<MemberProfileDto>
  /** Create one workspace invitation; the plaintext token is shown once. */
  inviteMember?(request: InviteMemberRequest): Promise<InviteCreatedDto>
  /** List workspace invitations. */
  listInvites?(): Promise<readonly InviteDto[]>
  /** Revoke one pending invitation. */
  revokeInvite?(inviteId: string): Promise<boolean>
  /** Change one member's workspace role. */
  setMemberRole?(request: SetMemberRoleRequest): Promise<MemberDto>
  /** Remove one member; sessions and tokens are revoked server-side. */
  removeMember?(userId: string): Promise<boolean>
  /** Enable or disable one account. */
  setAccountStatus?(request: SetAccountStatusRequest): Promise<MemberDto>
  /** List the caller's personal tokens without secrets. */
  listOwnTokens?(): Promise<readonly PersonalTokenDto[]>
  /** Issue one personal token for the caller. */
  createOwnToken?(request: CreateOwnTokenRequest): Promise<IssuedTokenDto>
  /** Revoke one personal token owned by the caller. */
  revokeOwnToken?(tokenId: string): Promise<boolean>
  /** Rotate one personal token owned by the caller. */
  rotateOwnToken?(request: RotateOwnTokenRequest): Promise<RotatedTokenDto>
  /** List one user's personal tokens for administrators. */
  listUserTokens?(userId: string): Promise<readonly PersonalTokenDto[]>
  /** List the caller's login sessions. */
  listOwnSessions?(): Promise<readonly SessionDto[]>
  /** List one user's login sessions for administrators. */
  listUserSessions?(userId: string): Promise<readonly SessionDto[]>
  /** List the caller's external identity bindings. */
  listOwnExternalIdentities?(): Promise<readonly ExternalIdentityDto[]>
  /** List one user's external identity bindings for administrators. */
  listUserExternalIdentities?(userId: string): Promise<readonly ExternalIdentityDto[]>
  /** Teams visible to the caller; archived teams are hidden unless requested. */
  listTeams?(options?: TeamListOptions): Promise<readonly TeamDto[]>
  /** Read one visible team with its roster. */
  getTeam?(teamId: string): Promise<TeamDto>
  /** Create one team; workspace owner/admin only. */
  createTeam?(request: CreateTeamRequest): Promise<TeamDto>
  /** Update one team's name, slug or visibility; team lead or owner/admin. */
  updateTeam?(request: UpdateTeamRequest): Promise<TeamDto>
  /** Replace one team's roster; team lead or owner/admin. */
  setTeamMembers?(request: SetTeamMembersRequest): Promise<TeamDto>
  /** Archive one team; workspace owner/admin only. */
  archiveTeam?(teamId: string): Promise<TeamDto>
  /** Restore one archived team; workspace owner/admin only. */
  unarchiveTeam?(teamId: string): Promise<TeamDto>
  /** Read the optional host Bot projection (no Matter table behind it). */
  listBots?(): Promise<readonly BotSummaryDto[]>
  /** Read one Bot's read-only detail projection; failures stay local to Bot detail. */
  getBot?(botId: string): Promise<BotDetailDto>
  /** Open DSH's Bot creation surface when the host provides it; never a Matter write. */
  openBotCreate?(): void
  /** Open DSH's Bot settings surface for one Bot when the host provides it. */
  openBotSettings?(botId: string): void
  /** Subscribe to live entity invalidations from the remote event feed. */
  subscribeChanges?(listener: (change: MatterIssueChange) => void): () => void
}

/** One entity invalidation delivered by a live Matter event. */
export interface MatterIssueChange {
  readonly kind: string
  readonly id: string
}

/** Which implementation backs a source; the sample one is shown with a hint. */
export type MatterSourceKind = "remote" | "sample"

/** A source plus where its data came from. */
export interface MatterSourceHandle {
  readonly kind: MatterSourceKind
  readonly source: MatterIssueSource
  /** Stop live subscriptions when the client plugin unloads. */
  readonly dispose?: () => void
}

import type { ViewType } from "@matter/vocab"

/** Sections the workspace tab can show. */
export type MatterSection = "projects" | "issues" | "docs" | "teams" | "deliverables" | "members"

/** How the issues section renders its data. */
export type IssuesView = ViewType
