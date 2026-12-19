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
  LinkDocumentRequest,
  SetAssigneesRequest,
  SetStatusRequest,
  UpdateIssueContentRequest,
  UpdateIssueRequest,
} from "@matter/issue-controller/types"
import type { CreateIssueRequest } from "@matter/issue-controller/types"
import type {
  ArchiveProjectRequest,
  CreateMilestoneRequest,
  CreateProjectRequest,
  CreateProjectUpdateRequest,
  DeleteMilestoneRequest,
  DeleteProjectUpdateRequest,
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
  DeleteDocumentRequest,
  MoveDocumentRequest,
  UpdateDocumentContentRequest,
  UpdateDocumentRequest,
} from "@matter/document-controller/types"
import type { Schema } from "./validate.ts"
import { boolean, literal, nullable, number, object, optional, string, stringList } from "./validate.ts"

/** Optional project-list filter. */
export interface ProjectListOptions {
  readonly includeArchived?: boolean
}

/** `matterProjects/list` arguments. */
export const projectListOptions: Schema<ProjectListOptions> = object<ProjectListOptions>({
  includeArchived: optional(boolean()),
})

/** `matterIssues/create` arguments. */
export const createIssueSchema = object<CreateIssueRequest>({
  requestId: string(),
  title: string(),
  issueType: string(),
  projectId: optional(string()),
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
    parentId: optional(nullable(string())),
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
  labels: optional(stringList()),
  startDate: optional(string()),
  startResolution: optional(string()),
  targetDate: optional(string()),
  targetResolution: optional(string()),
  members: optional(stringList()),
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
    labels: optional(stringList()),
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
  md: optional(string()),
  blocksJson: optional(string()),
  repoId: optional(string()),
  repoPath: optional(string()),
  repoRef: optional(string()),
  lifecycle: optional(string()),
  contentHash: optional(string()),
})

/** `matterDocuments/update` arguments. */
export const updateDocumentSchema = object<UpdateDocumentRequest>({
  documentId: string(),
  baseRev: number(),
  patch: object<NonNullable<UpdateDocumentRequest["patch"]>>({
    title: optional(string()),
    status: optional(nullable(string())),
    visibility: optional(string()),
  }),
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
