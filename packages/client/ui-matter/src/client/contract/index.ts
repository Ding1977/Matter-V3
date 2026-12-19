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
  CreateIssueRequest,
  GetIssueActivityRequest,
  IssueActivityItemDto,
  IssueActivityPageDto,
  IssueDetailDto,
  IssueDto,
  IssueEditorDto,
  IssueLinkDto,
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
import type {
  DocumentReferencesDto,
  DocumentReferencesAvailableDto,
  IssueReferencesDto,
  IssueReferencesAvailableDto,
} from "@matter/references-controller/types"

export type {
  DocumentReferencesAvailableDto,
  DocumentReferencesDto,
  IssueReferencesAvailableDto,
  IssueReferencesDto,

  CreateDocumentRequest,
  CreateIssueRequest,
  CreateProjectRequest,
  DocumentDto,
  DocumentEditorDto,
  DocumentTreeNodeDto,
  GetIssueActivityRequest,
  IssueActivityItemDto,
  IssueActivityPageDto,
  IssueDetailDto,
  IssueDto,
  IssueEditorDto,
  IssueLinkDto,
  LinkDocumentRequest,
  ProjectDto,
  SetAssigneesRequest,
  SetStatusRequest,
  UpdateIssueContentRequest,
  UpdateIssueRequest,
  UpdateProjectRequest,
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
  /** All work items of the workspace. */
  list(): Promise<readonly IssueDto[]>
  /** One work item with its assignees and document links. */
  get(issueId: string): Promise<IssueDetailDto>
  /** One issue's normalized activity page, newest first. */
  getIssueActivity?(request: GetIssueActivityRequest): Promise<IssueActivityPageDto>
  /** Create one work item from the create dialog. */
  create(request: CreateIssueRequest): Promise<IssueDto>
  /** Read the editable block tree and its content revision. */
  getForEditor?(issueId: string): Promise<IssueEditorDto>
  /** Replace the body through exactly one content channel. */
  updateContent?(request: UpdateIssueContentRequest): Promise<IssueDto>
  /** Update metadata fields under the issue revision check. */
  updateIssue?(request: UpdateIssueRequest): Promise<IssueDto>
  /** Change status under the issue revision check. */
  setStatus?(request: SetStatusRequest): Promise<IssueDto>
  /** Replace the assignee set; the returned ids are the canonical assignees. */
  setAssignees?(request: SetAssigneesRequest): Promise<readonly string[]>
  /** All projects of the workspace. */
  listProjects?(): Promise<readonly ProjectDto[]>
  /** Create one project; the key is derived when omitted. */
  createProject?(request: CreateProjectRequest): Promise<ProjectDto>
  /** Update a project's metadata under its revision check. */
  updateProject?(request: UpdateProjectRequest): Promise<ProjectDto>
  /** Move a project to archived under its revision check. */
  archiveProject?(request: { readonly projectId: string; readonly baseRev: number }): Promise<ProjectDto>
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

/** Sections the workspace tab can show; only `issues` has a body yet. */
export type MatterSection = "projects" | "issues" | "docs" | "deliverables" | "members"

/** How the issues section renders its data. */
export type IssuesView = "list" | "board"
