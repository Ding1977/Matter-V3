/**
 * Request schemas for every HTTP endpoint.
 *
 * Field lists are aligned with the controller DTOs through the generic `object<T>`
 * keyed by each request interface; a missing or renamed key is a compile error.
 * Schemas are runtime-only and reject unknown fields before a domain function runs.
 *
 * @module @matter/matter-server/schemas
 */

import type {
  AnswerAskRequest,
  AppendBotTimelineRequest,
  CreateIssuePropertyRequest,
  CreateLabelRequest,
  DeleteIssuePropertyRequest,
  DeleteLabelRequest,
  GetIssueActivityRequest,
  IssueCustomValue,
  IssueListFilters,
  LinkDocumentRequest,
  ListBotStatesRequest,
  SetAssigneesRequest,
  SetStatusRequest,
  UpdateIssueContentRequest,
  UpdateIssuePropertyRequest,
  UpdateIssueRequest,
  UpdateLabelRequest,
} from "@matter/issue-controller/types"
import type { CreateIssueRequest } from "@matter/issue-controller/types"
import type {
  AddProjectLinkRequest,
  ArchiveProjectRequest,
  CreateMilestoneRequest,
  CreateProjectRequest,
  CreateProjectUpdateRequest,
  CreateSavedViewRequest,
  DeleteMilestoneRequest,
  DeleteProjectUpdateRequest,
  DeleteSavedViewRequest,
  GetProjectActivityRequest,
  ListSavedViewsRequest,
  ProjectTrashRequest,
  ReorderMilestonesRequest,
  ReorderSavedViewsRequest,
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
  GetDocumentActivityRequest,
  MoveDocumentRequest,
  RemoveDocumentRelationRequest,
  UpdateDocumentContentRequest,
  UpdateDocumentRequest,
} from "@matter/document-controller/types"
import { DOCUMENT_STATUSES, DOCUMENT_VISIBILITIES } from "@matter/vocab"
import type {
  ChangeOwnPasswordRequest,
  CreateAgentRegistrationCodeRequest,
  CreateOwnTokenRequest,
  CreateUserTokenRequest,
  GrantResourceRequest,
  InviteMemberRequest,
  LinkOwnExternalIdentityRequest,
  ListResourceGrantsRequest,
  RegisterAgentRequest,
  ResetUserPasswordRequest,
  RevokeResourceRequest,
  RevokeUserSessionRequest,
  RevokeUserTokenRequest,
  RotateOwnTokenRequest,
  RotateUserTokenRequest,
  SetAccountStatusRequest,
  SetMemberRoleRequest,
  UnlinkOwnExternalIdentityRequest,
  UnlinkUserExternalIdentityRequest,
  UpdateWorkspaceRequest,
} from "@matter/identity-controller/types"
import type {
  CreateTeamRequest,
  SetTeamMembersRequest,
  TeamListOptions,
  TeamMemberInputDto,
  UpdateTeamRequest,
} from "@matter/team-controller/types"
import type { CreateCommentRequest } from "@matter/comment-controller/types"
import type { Schema } from "./validate.ts"
import { boolean, isRecord, literal, nullable, number, object, optional, string, stringList, ValidationError } from "./validate.ts"

/** Optional project-list filter. */
export interface ProjectListOptions {
  readonly includeArchived?: boolean
  readonly includeDeleted?: boolean
}

/** `matterProjects/list` arguments. */
export const projectListOptions: Schema<ProjectListOptions> = object<ProjectListOptions>({
  includeArchived: optional(boolean()),
  includeDeleted: optional(boolean()),
})

/** Raw saved-view config: domain validation owns the versioned shape. */
function savedViewConfigSchema(): Schema<never> {
  return {
    parse(value, path) {
      if (!isRecord(value)) throw new ValidationError(path, "expected saved-view config object")
      return value as never
    },
  }
}

/** `matterIssues/list` arguments. */
export const issueListOptions: Schema<IssueListFilters> = object<IssueListFilters>({
  projectId: optional(string()),
  milestoneId: optional(string()),
})

/** `matterIssues/getActivity` arguments. */
export const getIssueActivitySchema = object<GetIssueActivityRequest>({
  issueId: string(),
  limit: optional(number()),
  beforeSeq: optional(number()),
})

/** `matterIssues/appendBotTimeline` arguments; payload is an arbitrary JSON summary object checked by the domain. */
export const appendBotTimelineSchema = object<AppendBotTimelineRequest>({
  requestId: string(),
  issueId: string(),
  sourceKind: string(),
  sourceId: string(),
  event: string(),
  actorId: optional(string()),
  at: optional(number()),
  payload: {
    parse(value, path) {
      if (!isRecord(value)) throw new ValidationError(path, "expected summary payload object")
      return value as unknown as AppendBotTimelineRequest["payload"]
    },
  },
})

/** `matterIssues/answerAsk` arguments. */
export const answerAskSchema = object<AnswerAskRequest>({
  requestId: string(),
  issueId: string(),
  askId: string(),
  choices: optional(stringList()),
  text: optional(string()),
})

/** `matterIssues/listBotStates` arguments. */
export const listBotStatesSchema = object<ListBotStatesRequest>({
  limit: optional(number()),
})

/** `matterIssues/create` arguments. */
export const createIssueSchema = object<CreateIssueRequest>({
  requestId: string(),
  title: string(),
  issueType: string(),
  projectId: optional(string()),
  teamId: optional(string()),
  kind: optional(string()),
  priority: optional(string()),
  areas: optional(stringList()),
  labels: optional(stringList()),
  milestone: optional(string()),
  milestoneId: optional(string()),
  startDate: optional(string()),
  dueDate: optional(string()),
  assignees: optional(stringList()),
  md: optional(string()),
  blocksJson: optional(string()),
})

/** Dynamic custom-field value map: property id to scalar/array value or null. */
function customFieldsSchema(): Schema<Readonly<Record<string, IssueCustomValue | null>>> {
  return {
    parse(value, path) {
      if (!isRecord(value)) throw new ValidationError(path, "expected object of custom field values")
      const out: Record<string, IssueCustomValue | null> = {}
      for (const [key, raw] of Object.entries(value)) {
        if (raw === null || typeof raw === "string" || typeof raw === "boolean" || (typeof raw === "number" && Number.isFinite(raw))) {
          out[key] = raw
          continue
        }
        if (Array.isArray(raw) && raw.every(entry => typeof entry === "string")) {
          out[key] = raw as readonly string[]
          continue
        }
        throw new ValidationError(`${path}.${key}`, "expected string, number, boolean, string array or null")
      }
      return out
    },
  }
}

/** `matterIssues/update` arguments. */
export const updateIssueSchema = object<UpdateIssueRequest>({
  issueId: string(),
  baseRev: number(),
  patch: object<NonNullable<UpdateIssueRequest["patch"]>>({
    title: optional(string()),
    issueType: optional(string()),
    startDate: optional(nullable(string())),
    kind: optional(nullable(string())),
    priority: optional(nullable(string())),
    areas: optional(stringList()),
    labels: optional(stringList()),
    milestone: optional(nullable(string())),
    milestoneId: optional(nullable(string())),
    dueDate: optional(nullable(string())),
    projectId: optional(nullable(string())),
    teamId: optional(nullable(string())),
    parentId: optional(nullable(string())),
    customFields: optional(customFieldsSchema()),
  }),
})

/** `matterIssues/updateContent` arguments. */
export const updateIssueContentSchema = object<UpdateIssueContentRequest>({
  issueId: string(),
  baseContentRev: number(),
  md: optional(string()),
  blocksJson: optional(string()),
})

/** `matterIssues/setAssignees` arguments. */
export const setAssigneesSchema = object<SetAssigneesRequest>({
  issueId: string(),
  memberIds: stringList(),
})

/** `matterIssues/setStatus` arguments. */
export const setStatusSchema = object<SetStatusRequest>({
  issueId: string(),
  baseRev: number(),
  status: string(),
  noDeliverableReason: optional(string()),
})

/** `matterIssues/createProperty` arguments. */
export const createIssuePropertySchema = object<CreateIssuePropertyRequest>({
  name: string(),
  type: literal(["text", "number", "date", "select", "multi", "checkbox", "url", "person", "relation"] as const),
  options: optional(stringList()),
})

/** `matterIssues/updateProperty` arguments. */
export const updateIssuePropertySchema = object<UpdateIssuePropertyRequest>({
  propertyId: string(),
  type: literal(["text", "number", "date", "select", "multi", "checkbox", "url", "person", "relation"] as const),
  options: optional(stringList()),
})

/** `matterIssues/deleteProperty` arguments. */
export const deleteIssuePropertySchema = object<DeleteIssuePropertyRequest>({
  propertyId: string(),
})

/** `matterIssues/createLabel` arguments. */
export const createLabelSchema = object<CreateLabelRequest>({
  name: string(),
  color: string(),
})

/** `matterIssues/updateLabel` arguments. */
export const updateLabelSchema = object<UpdateLabelRequest>({
  labelId: string(),
  color: string(),
})

/** `matterIssues/deleteLabel` arguments. */
export const deleteLabelSchema = object<DeleteLabelRequest>({
  labelId: string(),
})

/** `matterIssues/linkDocument` and `unlinkDocument` arguments. */
export const linkDocumentSchema = object<LinkDocumentRequest>({
  issueId: string(),
  documentId: string(),
  role: string(),
})

/** `matterProjects/create` arguments. */
export const createProjectSchema = object<CreateProjectRequest>({
  requestId: string(),
  title: string(),
  key: optional(string()),
  status: optional(string()),
  priority: optional(string()),
  leadId: optional(string()),
  dshWorkspaceId: optional(string()),
  teamId: optional(string()),
  labels: optional(stringList()),
  startDate: optional(string()),
  startResolution: optional(string()),
  targetDate: optional(string()),
  targetResolution: optional(string()),
  members: optional(stringList()),
  summary: optional(string()),
  icon: optional(string()),
  color: optional(string()),
  updateCadence: optional(string()),
})

/** `matterProjects/update` arguments. */
export const updateProjectSchema = object<UpdateProjectRequest>({
  projectId: string(),
  baseRev: number(),
  patch: object<NonNullable<UpdateProjectRequest["patch"]>>({
    title: optional(string()),
    status: optional(string()),
    priority: optional(nullable(string())),
    leadId: optional(nullable(string())),
    dshWorkspaceId: optional(nullable(string())),
    teamId: optional(nullable(string())),
    labels: optional(stringList()),
    summary: optional(nullable(string())),
    icon: optional(nullable(string())),
    color: optional(nullable(string())),
    updateCadence: optional(nullable(string())),
    startDate: optional(nullable(string())),
    startResolution: optional(nullable(string())),
    targetDate: optional(nullable(string())),
    targetResolution: optional(nullable(string())),
  }),
})

/** `matterProjects/archive` arguments. */
export const archiveProjectSchema = object<ArchiveProjectRequest>({
  projectId: string(),
  baseRev: number(),
})

/** `matterProjects/unarchive` arguments. */
export const unarchiveProjectSchema = object<UnarchiveProjectRequest>({
  projectId: string(),
  baseRev: number(),
  status: optional(string()),
})

/** `matterProjects/setMembers` arguments. */
export const setProjectMembersSchema = object<SetProjectMembersRequest>({
  projectId: string(),
  baseRev: number(),
  memberIds: stringList(),
})

/** `matterProjects/trash`, `restore` and `purge` arguments. */
export const projectTrashSchema = object<ProjectTrashRequest>({
  projectId: string(),
  baseRev: number(),
})

/** `matterProjects/addLink` arguments. */
export const addProjectLinkSchema = object<AddProjectLinkRequest>({
  projectId: string(),
  url: string(),
  label: optional(string()),
  requestId: optional(string()),
})

/** `matterProjects/listActivity` arguments. */
export const listProjectActivitySchema = object<GetProjectActivityRequest>({
  projectId: string(),
  limit: optional(number()),
  beforeSeq: optional(number()),
})

/** `matterProjects/listViews` arguments. */
export const listSavedViewsSchema = object<ListSavedViewsRequest>({
  scopeKind: string(),
  scopeId: string(),
})

/** `matterProjects/createView` arguments. */
export const createSavedViewSchema = object<CreateSavedViewRequest>({
  requestId: string(),
  scopeKind: string(),
  scopeId: string(),
  name: string(),
  config: savedViewConfigSchema(),
  sortKey: optional(string()),
})

/** `matterProjects/updateView` arguments. */
export const updateSavedViewSchema = object<UpdateSavedViewRequest>({
  viewId: string(),
  baseRev: number(),
  patch: object<NonNullable<UpdateSavedViewRequest["patch"]>>({
    name: optional(string()),
    config: optional(savedViewConfigSchema()),
    sortKey: optional(string()),
  }),
})

/** `matterProjects/deleteView` arguments. */
export const deleteSavedViewSchema = object<DeleteSavedViewRequest>({
  viewId: string(),
  baseRev: number(),
})

/** `matterProjects/reorderViews` arguments. */
export const reorderSavedViewsSchema = object<ReorderSavedViewsRequest>({
  scopeKind: string(),
  scopeId: string(),
  ids: stringList(),
})

/** `matterProjects/createMilestone` arguments. */
export const createMilestoneSchema = object<CreateMilestoneRequest>({
  requestId: string(),
  projectId: string(),
  title: string(),
  targetDate: optional(string()),
  sortKey: optional(string()),
  md: optional(string()),
  blocksJson: optional(string()),
})

/** `matterProjects/updateMilestone` arguments. */
export const updateMilestoneSchema = object<UpdateMilestoneRequest>({
  milestoneId: string(),
  baseRev: number(),
  patch: object<NonNullable<UpdateMilestoneRequest["patch"]>>({
    title: optional(string()),
    targetDate: optional(nullable(string())),
  }),
})

/** `matterProjects/updateMilestoneContent` arguments. */
export const updateMilestoneContentSchema = object<UpdateMilestoneContentRequest>({
  milestoneId: string(),
  baseContentRev: number(),
  md: optional(string()),
  blocksJson: optional(string()),
})

/** `matterProjects/deleteMilestone` arguments. */
export const deleteMilestoneSchema = object<DeleteMilestoneRequest>({
  milestoneId: string(),
  baseRev: number(),
})

/** `matterProjects/reorderMilestones` arguments. */
export const reorderMilestonesSchema = object<ReorderMilestonesRequest>({
  projectId: string(),
  ids: stringList(),
})

/** `matterProjects/createUpdate` arguments. */
export const createProjectUpdateSchema = object<CreateProjectUpdateRequest>({
  requestId: string(),
  projectId: string(),
  health: string(),
  md: optional(string()),
  blocksJson: optional(string()),
})

/** `matterProjects/updateUpdate` arguments. */
export const updateProjectUpdateSchema = object<UpdateProjectUpdateRequest>({
  updateId: string(),
  baseRev: number(),
  baseContentRev: optional(number()),
  health: optional(string()),
  md: optional(string()),
  blocksJson: optional(string()),
})

/** `matterProjects/deleteUpdate` arguments. */
export const deleteProjectUpdateSchema = object<DeleteProjectUpdateRequest>({
  updateId: string(),
  baseRev: number(),
})

/** `matterDocuments/create` arguments. */
export const createDocumentSchema = object<CreateDocumentRequest>({
  requestId: string(),
  kind: string(),
  source: string(),
  title: string(),
  parentId: optional(string()),
  projectId: optional(string()),
  teamId: optional(string()),
  md: optional(string()),
  blocksJson: optional(string()),
  repoId: optional(string()),
  repoPath: optional(string()),
  repoRef: optional(string()),
  docTier: optional(string()),
  labels: optional(stringList()),
  lifecycle: optional(string()),
  status: optional(literal(DOCUMENT_STATUSES)),
  visibility: optional(literal(DOCUMENT_VISIBILITIES)),
  contentHash: optional(string()),
})

/** `matterDocuments/update` arguments. */
export const updateDocumentSchema = object<UpdateDocumentRequest>({
  documentId: string(),
  baseRev: number(),
  patch: object<NonNullable<UpdateDocumentRequest["patch"]>>({
    title: optional(string()),
    status: optional(literal(DOCUMENT_STATUSES)),
    visibility: optional(literal(DOCUMENT_VISIBILITIES)),
    labels: optional(stringList()),
    teamId: optional(nullable(string())),
  }),
})

/** `matterDocuments/listRelations` arguments. */
export const listDocumentRelationsSchema = object<{ documentId: string }>({
  documentId: string(),
})

/** `matterDocuments/addRelation` arguments. */
export const addDocumentRelationSchema = object<AddDocumentRelationRequest>({
  documentId: string(),
  targetDocumentId: string(),
  relationType: optional(string()),
  description: optional(string()),
})

/** `matterDocuments/removeRelation` arguments. */
export const removeDocumentRelationSchema = object<RemoveDocumentRelationRequest>({
  relationId: string(),
  documentId: optional(string()),
})

/** `matterDocuments/getActivity` arguments. */
export const getDocumentActivitySchema = object<GetDocumentActivityRequest>({
  documentId: string(),
  limit: optional(number()),
  beforeSeq: optional(number()),
})

/** `matterDocuments/updateContent` arguments. */
export const updateDocumentContentSchema = object<UpdateDocumentContentRequest>({
  documentId: string(),
  baseContentRev: number(),
  md: optional(string()),
  blocksJson: optional(string()),
})

/** `matterDocuments/move` arguments. */
export const moveDocumentSchema = object<MoveDocumentRequest>({
  documentId: string(),
  baseRev: number(),
  parentId: nullable(string()),
  sortKey: optional(string()),
})

/** `matterDocuments/delete` arguments. */
export const deleteDocumentSchema = object<DeleteDocumentRequest>({
  documentId: string(),
  mode: literal(["cascade", "reparent"]),
})

/** `matterIdentity/updateWorkspace` arguments. */
export const updateWorkspaceSchema = object<UpdateWorkspaceRequest>({
  name: optional(string()),
  description: optional(string()),
})

/** `matterIdentity/changeOwnPassword` arguments. */
export const changeOwnPasswordSchema = object<ChangeOwnPasswordRequest>({
  currentPassword: string(),
  password: string(),
})

/** `matterIdentity/resetUserPassword` arguments. */
export const resetUserPasswordSchema = object<ResetUserPasswordRequest>({
  userId: string(),
  password: string(),
})

/** `matterIdentity/createAgentRegistrationCode` arguments. */
export const createAgentRegistrationCodeSchema = object<CreateAgentRegistrationCodeRequest>({
  requestId: string(),
  channelId: string(),
  role: optional(string()),
  channelRole: optional(literal(["worker", "observer"])),
  scopes: optional(stringList()),
  tokenName: optional(string()),
  ttlMs: optional(number()),
})

/** `matterIdentity/registerAgent` arguments. */
export const registerAgentSchema = object<RegisterAgentRequest>({
  requestId: string(),
  name: string(),
  email: optional(string()),
  role: optional(string()),
  channelId: string(),
  channelRole: optional(literal(["worker", "observer"])),
  scopes: optional(stringList()),
  tokenName: optional(string()),
  ttlMs: optional(number()),
})

/** `matterIdentity/listResourceGrants` arguments. */
export const listResourceGrantsSchema = object<ListResourceGrantsRequest>({
  resourceKind: string(),
  resourceId: string(),
})

/** `matterIdentity/grantResource` arguments. */
export const grantResourceSchema = object<GrantResourceRequest>({
  resourceKind: string(),
  resourceId: string(),
  userId: string(),
  action: optional(string()),
})

/** `matterIdentity/revokeResource` arguments. */
export const revokeResourceSchema = object<RevokeResourceRequest>({
  resourceKind: string(),
  resourceId: string(),
  userId: string(),
  action: optional(string()),
})

/** `matterIdentity/inviteMember` arguments. */
export const inviteMemberSchema = object<InviteMemberRequest>({
  requestId: string(),
  email: string(),
  role: string(),
  ttlMs: optional(number()),
})

/** `matterIdentity/setMemberRole` arguments. */
export const setMemberRoleSchema = object<SetMemberRoleRequest>({
  userId: string(),
  role: string(),
})

/** `matterIdentity/setAccountStatus` arguments. */
export const setAccountStatusSchema = object<SetAccountStatusRequest>({
  userId: string(),
  status: literal(["active", "disabled"]),
})

/** `matterIdentity/createOwnToken` arguments. */
export const createOwnTokenSchema = object<CreateOwnTokenRequest>({
  requestId: string(),
  name: string(),
  scopes: optional(stringList()),
  ttlMs: optional(number()),
})

/** `matterIdentity/createUserToken` arguments. */
export const createUserTokenSchema = object<CreateUserTokenRequest>({
  userId: string(),
  requestId: string(),
  name: string(),
  scopes: optional(stringList()),
  ttlMs: optional(number()),
})

/** `matterIdentity/rotateOwnToken` arguments. */
export const rotateOwnTokenSchema = object<RotateOwnTokenRequest>({
  requestId: string(),
  tokenId: string(),
  name: string(),
  scopes: optional(stringList()),
  ttlMs: optional(number()),
})

/** `matterIdentity/rotateUserToken` arguments. */
export const rotateUserTokenSchema = object<RotateUserTokenRequest>({
  userId: string(),
  requestId: string(),
  tokenId: string(),
  name: string(),
  scopes: optional(stringList()),
  ttlMs: optional(number()),
})

/** `matterIdentity/revokeUserToken` arguments. */
export const revokeUserTokenSchema = object<RevokeUserTokenRequest>({
  userId: string(),
  tokenId: string(),
})

/** `matterIdentity/revokeUserSession` arguments. */
export const revokeUserSessionSchema = object<RevokeUserSessionRequest>({
  userId: string(),
  sessionId: string(),
})

/** `matterIdentity/linkOwnExternalIdentity` arguments. */
export const linkOwnExternalIdentitySchema = object<LinkOwnExternalIdentityRequest>({
  provider: string(),
  externalId: string(),
  login: optional(string()),
})

/** `matterIdentity/unlinkOwnExternalIdentity` arguments. */
export const unlinkOwnExternalIdentitySchema = object<UnlinkOwnExternalIdentityRequest>({
  provider: string(),
  externalId: string(),
})

/** `matterIdentity/unlinkUserExternalIdentity` arguments. */
export const unlinkUserExternalIdentitySchema = object<UnlinkUserExternalIdentityRequest>({
  userId: string(),
  provider: string(),
  externalId: string(),
})

/** Team member list schema; each entry carries only memberId and role. */
function teamMemberListSchema(): Schema<readonly TeamMemberInputDto[]> {
  return {
    parse(value, path) {
      if (!Array.isArray(value)) throw new ValidationError(path, "expected array of team members")
      return value.map((entry, index) => {
        const entryPath = `${path}[${String(index)}]`
        if (!isRecord(entry)) throw new ValidationError(entryPath, "expected object")
        for (const key of Object.keys(entry)) {
          if (key !== "memberId" && key !== "role") throw new ValidationError(`${entryPath}.${key}`, "unexpected field")
        }
        const memberId = entry["memberId"]
        const role = entry["role"]
        if (typeof memberId !== "string") throw new ValidationError(`${entryPath}.memberId`, "expected string")
        if (typeof role !== "string") throw new ValidationError(`${entryPath}.role`, "expected string")
        return { memberId, role }
      })
    },
  }
}

/** Non-empty string schema for ids and bodies. */
function nonEmptyString(): Schema<string> {
  return {
    parse(value, path) {
      const text = string().parse(value, path)
      if (text.trim() === "") throw new ValidationError(path, "expected non-empty string")
      return text
    },
  }
}

/** `matterComments/create` arguments. */
export const createCommentSchema = object<CreateCommentRequest>({
  requestId: nonEmptyString(),
  entityKind: literal(["issue", "project", "document"] as const),
  entityId: nonEmptyString(),
  md: nonEmptyString(),
  parentId: optional(string()),
})

/** `matterTeams/list` options. */
export const teamListOptionsSchema = object<TeamListOptions>({
  includeArchived: optional(boolean()),
})

/** `matterTeams/create` arguments. */
export const createTeamSchema = object<CreateTeamRequest>({
  requestId: string(),
  name: string(),
  slug: optional(string()),
  visibility: optional(string()),
  members: optional(teamMemberListSchema()),
})

/** `matterTeams/update` arguments. */
export const updateTeamSchema = object<UpdateTeamRequest>({
  teamId: string(),
  patch: object<NonNullable<UpdateTeamRequest["patch"]>>({
    name: optional(string()),
    slug: optional(string()),
    visibility: optional(string()),
  }),
})

/** `matterTeams/setMembers` arguments. */
export const setTeamMembersSchema = object<SetTeamMembersRequest>({
  teamId: string(),
  members: teamMemberListSchema(),
})
