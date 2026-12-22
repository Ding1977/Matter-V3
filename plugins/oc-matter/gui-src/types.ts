/**
 * Wire DTO shapes consumed by the Matter desktop plugin.
 *
 * Mirrors the DTOs published by the controller packages and the standalone
 * Matter service. Kept local to the plugin so its server and GUI folders carry
 * their own contract without workspace links.
 *
 * @module @matter/oc-matter/gui-src/types
 */

/** One workspace (organization) profile as the desktop plugin receives it. */
export interface WorkspaceDto {
  readonly workspaceId: string
  readonly name: string
  readonly slug: string
  readonly description?: string
  readonly createdAt: number
  readonly updatedAt: number
}

/** Update one workspace (organization) display name and/or description. */
export interface UpdateWorkspaceRequest {
  readonly name?: string
  readonly description?: string
}

/** One workspace member as the desktop plugin receives it. */
export interface MemberDto {
  readonly workspaceId: string
  readonly userId: string
  readonly email: string
  readonly name: string
  readonly role: string
  readonly kind: string
  readonly status: string
}

/** Current caller identity and non-empty narrowing scopes. */
export interface WhoAmIDto extends MemberDto {
  readonly scopes?: readonly string[]
}

/** One invitation row without its token hash. */
export interface InviteDto {
  readonly inviteId: string
  readonly workspaceId: string
  readonly email: string
  readonly role: string
  readonly expiresAt: number
  readonly acceptedAt?: number
  readonly createdBy: string
  readonly createdAt: number
}

/** Result of creating one invitation. */
export interface InviteCreatedDto extends InviteDto {
  readonly token: string
}

/** One personal token without its secret. */
export interface PersonalTokenDto {
  readonly tokenId: string
  readonly userId: string
  readonly name: string
  readonly scopes: readonly string[]
  readonly expiresAt?: number
  readonly revokedAt?: number
  readonly createdAt: number
}

/** Result of issuing one personal token. */
export interface IssuedTokenDto {
  readonly tokenId: string
  readonly token: string
  readonly expiresAt?: number
}

/** Result of rotating one personal token. */
export interface RotatedTokenDto extends IssuedTokenDto {
  readonly previousTokenId: string
}

/** One external system link as the client receives it. */
export interface IssueExternalLinkDto {
  readonly provider: string
  readonly kind: string
  readonly externalId: string
  readonly url?: string
}

/** One work item as list and detail reads expose it. */
export interface IssueDto {
  readonly id: string
  readonly workspaceId: string
  readonly projectId?: string
  readonly parentId?: string
  readonly title: string
  readonly status: string
  readonly issueType: string
  readonly kind?: string
  readonly priority?: string
  readonly areas: readonly string[]
  readonly labels: readonly string[]
  readonly milestone?: string
  readonly milestoneId?: string
  readonly startDate?: string
  readonly dueDate?: string
  readonly assignees?: readonly string[]
  readonly noDeliverableReason?: string
  readonly md?: string
  readonly rev: number
  readonly contentRev: number
  readonly deletedAt?: number
  readonly createdAt: number
  readonly updatedAt: number
  readonly externalLinks?: readonly IssueExternalLinkDto[]
}

/** One document link on a work item. */
export interface IssueLinkDto {
  readonly documentId: string
  readonly role: string
}

/** Detail read: the item plus relations. */
export interface IssueDetailDto {
  readonly issue: IssueDto
  readonly assignees: readonly string[]
  readonly links: readonly IssueLinkDto[]
}

/** Editor-only read of one work item body. */
export interface IssueEditorDto {
  readonly id: string
  readonly md: string
  readonly blocksJson: string
  readonly contentRev: number
}

/** Create request on the wire. */
export interface CreateIssueRequest {
  readonly requestId: string
  readonly title: string
  readonly issueType: string
  readonly projectId?: string
  readonly kind?: string
  readonly priority?: string
  readonly areas?: readonly string[]
  readonly labels?: readonly string[]
  readonly milestone?: string
  readonly milestoneId?: string
  readonly startDate?: string
  readonly dueDate?: string
  readonly assignees?: readonly string[]
  readonly md?: string
  readonly blocksJson?: string
}

/** Fields patch for one work item. */
export interface IssueFieldsPatch {
  readonly title?: string
  readonly issueType?: string
  readonly startDate?: string | null
  readonly kind?: string | null
  readonly priority?: string | null
  readonly areas?: readonly string[]
  readonly labels?: readonly string[]
  readonly milestone?: string | null
  readonly milestoneId?: string | null
  readonly dueDate?: string | null
  readonly projectId?: string | null
  readonly parentId?: string | null
}

/** Field update on the wire. */
export interface UpdateIssueRequest {
  readonly issueId: string
  readonly baseRev: number
  readonly patch: IssueFieldsPatch
}

/** Body write on the wire; exactly one channel. */
export interface UpdateIssueContentRequest {
  readonly issueId: string
  readonly baseContentRev: number
  readonly md?: string
  readonly blocksJson?: string
}

/** Assignee replacement on the wire. */
export interface SetAssigneesRequest {
  readonly issueId: string
  readonly memberIds: readonly string[]
}

/** Status change on the wire. */
export interface SetStatusRequest {
  readonly issueId: string
  readonly baseRev: number
  readonly status: string
  readonly noDeliverableReason?: string
}

/** Link request on the wire. */
export interface LinkDocumentRequest {
  readonly issueId: string
  readonly documentId: string
  readonly role: string
}

/** One project as the client receives it (property pickers use the subset). */
export interface ProjectDto {
  readonly id: string
  readonly workspaceId: string
  readonly key: string
  readonly title: string
  readonly status: string
  readonly priority?: string
  readonly leadId?: string
  readonly labels?: readonly string[]
  readonly memberIds?: readonly string[]
  readonly rev: number
  readonly createdAt: number
  readonly updatedAt: number
}

/** One document node as the client receives it. */
export interface DocumentDto {
  readonly id: string
  readonly workspaceId: string
  readonly projectId?: string
  readonly parentId?: string
  readonly kind: string
  readonly source: string
  readonly path: string
  readonly title: string
  readonly status?: string
  readonly visibility: string
  readonly repoId?: string
  readonly repoPath?: string
  readonly lifecycle?: string
  readonly md?: string
  readonly rev: number
  readonly contentRev: number
  readonly createdAt: number
  readonly updatedAt: number
}

/** One outgoing reference row. */
export interface OutgoingReferenceDto {
  readonly targetKind: string
  readonly targetId: string
  readonly anchor: string
  readonly origin: string
  readonly authorText: string
  readonly snippet: string
  readonly status: string
  readonly targetTitle?: string
}

/** One incoming reference row. */
export interface IncomingReferenceDto {
  readonly sourceKind: string
  readonly sourceId: string
  readonly sourceTitle: string
  readonly origin: string
  readonly anchor: string
  readonly authorText: string
  readonly snippet: string
}

/** One document linked to a work item. */
export interface IssueLinkedDocumentDto {
  readonly documentId: string
  readonly role: string
  readonly title: string
  readonly kind: string
  readonly source: string
}

/** Work-item references response as the client receives it. */
export type IssueReferencesDto =
  | { readonly status: "unavailable" }
  | {
      readonly status: "ok"
      readonly id: string
      readonly title: string
      readonly issueType: string
      readonly issueStatus: string
      readonly contentStatus: string
      readonly outgoing: readonly OutgoingReferenceDto[]
      readonly incoming: readonly IncomingReferenceDto[]
      readonly linkedDocuments: readonly IssueLinkedDocumentDto[]
    }

/** One event frame from the realtime outbox. */
export interface EventFrameDto {
  readonly seq: number
  readonly type: string
  readonly entityKind: string
  readonly entityId: string
  readonly rev?: number
  readonly actorId?: string
  readonly at: number
  readonly fieldsJson?: string
  readonly ids?: readonly string[]
  readonly invalidate?: readonly string[]
  readonly reset?: boolean
}

/** One cursor poll result. */
export interface EventPollResult {
  readonly events: readonly EventFrameDto[]
  readonly next: number
  readonly reset: boolean
}

/** Structured error body carried by every Matter envelope. */
export interface MatterErrorBodyDto {
  readonly code: string
  readonly message: string
  readonly details?: unknown
}

/** Connection diagnostics from `matterSystem/status`. */
export interface SystemStatusDto {
  readonly configured: boolean
  readonly baseUrl: string | null
  readonly tokenEnv: string
  readonly hasToken: boolean
  readonly problem: string | null
  readonly events: { readonly state: string; readonly message?: string }
}

/** Successful connection test result. */
export interface SystemTestDto {
  readonly baseUrl: string | null
  readonly tokenEnv: string
  readonly health: boolean
  readonly authenticated: boolean
}

/** Work-item status vocabulary, mirrored from `@matter/vocab`. */
export const ISSUE_STATUSES = ["backlog", "todo", "in_progress", "in_review", "done", "canceled", "duplicate"] as const

/** Work-item type vocabulary, mirrored from `@matter/vocab`. */
export const ISSUE_TYPES = ["feature", "bug", "task"] as const

/** Work-item priority vocabulary, mirrored from `@matter/vocab`. */
export const ISSUE_PRIORITIES = ["p0", "p1", "p2", "p3", "none"] as const

/** Document link roles, mirrored from `@matter/vocab`. */
export const DOCUMENT_LINK_ROLES = [
  "proposal",
  "decision",
  "spec",
  "plan",
  "report",
  "reference",
  "deliverable",
  "review",
  "postmortem",
  "upgrade-guide",
] as const
