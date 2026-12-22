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
  CreateIssuePropertyRequest,
  CreateLabelRequest,
  DeleteIssuePropertyRequest,
  DeleteLabelRequest,
  GetIssueActivityRequest,
  IssueCustomValue,
  IssueListFilters,
  LinkDocumentRequest,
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
  CreateDocumentRequest,
  DeleteDocumentRequest,
  GetDocumentActivityRequest,
  MoveDocumentRequest,
  UpdateDocumentContentRequest,
  UpdateDocumentRequest,
} from "@matter/document-controller/types"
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
  teamId: optional(string()),
  dshWorkspaceId: optional(string()),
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
    teamId: optional(nullable(string())),
    dshWorkspaceId: optional(nullable(string())),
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
    labels: optional(stringList()),
    teamId: optional(nullable(string())),
  }),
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
