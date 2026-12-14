/**
 * Matter's shared state vocabulary: the single home for enumerations that both
 * the host domains and the browser client must agree on.
 *
 * The file has no imports by design. A client bundle that reaches a domain
 * package pulls in `node:sqlite` or `node:crypto` transitively and fails at
 * startup, far from the line that caused it; keeping the literals here makes
 * "browser-safe" a structural property instead of a habit. `tests/vocab.spec.ts`
 * asserts this file contains no import form.
 *
 * Add a value only when a current consumer exists. Derived union types come
 * from the arrays, never from a second hand-written literal.
 *
 * @module @matter/vocab
 */

/**
 * Work-item status, aligned with the GitHub `state` / `state_reason` pairs and
 * with the five board columns the product shows.
 */
export const ISSUE_STATUSES = [
  "backlog",
  "todo",
  "in_progress",
  "in_review",
  "done",
  "canceled",
  "duplicate",
] as const

/** One work-item status. */
export type IssueStatus = (typeof ISSUE_STATUSES)[number]

/** Work-item type, mapped one-to-one onto the native GitHub Issue Type. */
export const ISSUE_TYPES = ["feature", "bug", "task"] as const

/** One work-item type. */
export type IssueType = (typeof ISSUE_TYPES)[number]

/** Work-item priority, aligned with the `p0`–`p3` labels and the project field. */
export const ISSUE_PRIORITIES = ["p0", "p1", "p2", "p3", "none"] as const

/** One work-item priority. */
export type IssuePriority = (typeof ISSUE_PRIORITIES)[number]

/** Project status. */
export const PROJECT_STATUSES = ["planned", "active", "paused", "completed", "archived"] as const

/** One project status. */
export type ProjectStatus = (typeof PROJECT_STATUSES)[number]

/** Project health, shown beside the status without changing it. */
export const PROJECT_HEALTHS = ["on-track", "at-risk", "off-track"] as const

/** One project health value. */
export type ProjectHealth = (typeof PROJECT_HEALTHS)[number]

/**
 * Where a document's正文 truth lives. `matter` keeps the block tree as truth;
 * `repo` treats the Markdown file in Git as truth and stores no blocks.
 */
export const DOCUMENT_SOURCES = ["matter", "repo"] as const

/** One document truth source. */
export type DocumentSource = (typeof DOCUMENT_SOURCES)[number]

/** Document tree node kind. */
export const DOCUMENT_NODE_KINDS = ["folder", "doc"] as const

/** One document tree node kind. */
export type DocumentNodeKind = (typeof DOCUMENT_NODE_KINDS)[number]

/** Visibility a document can take; `inherit` follows the nearest ancestor. */
export const DOCUMENT_VISIBILITIES = ["inherit", "workspace", "private"] as const

/** One document visibility. */
export type DocumentVisibility = (typeof DOCUMENT_VISIBILITIES)[number]

/**
 * Lifecycle of a repository-mapped Agent Note, taken from its directory. The
 * value mirrors the note's `Status:` line; `archived` notes are frozen history.
 */
export const REPO_DOCUMENT_LIFECYCLES = ["proposed", "implemented", "rejected", "archived"] as const

/** One repository Note lifecycle. */
export type RepoDocumentLifecycle = (typeof REPO_DOCUMENT_LIFECYCLES)[number]

/**
 * Role a document plays for a work item. The first six are the deliverable
 * roles the product needs; the last four follow the DSH research flow so the
 * same link table can carry proposals, retrospectives, and upgrade guides.
 */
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

/** One document link role. */
export type DocumentLinkRole = (typeof DOCUMENT_LINK_ROLES)[number]

/** Deepest allowed document tree depth, counting the root folder as one. */
export const MAX_DOCUMENT_DEPTH = 8


/**
 * Workspace role. This is the only authorization input besides ownership;
 * `MEMBER_KINDS` never participates (see the identity note, D5).
 */
export const MEMBER_ROLES = ["owner", "admin", "member", "viewer"] as const

/** One workspace role. */
export type MemberRole = (typeof MEMBER_ROLES)[number]

/**
 * Kind of a member: human or agent. Display and audit only — the matrix gives
 * both the same permissions at the same role, so this never reaches a decision.
 */
export const MEMBER_KINDS = ["human", "agent"] as const

/** One member kind. */
export type MemberKind = (typeof MEMBER_KINDS)[number]

/** Resource families the permission matrix covers. */
export const RESOURCE_KINDS = ["workspace", "project", "issue", "document", "session"] as const

/** One resource family. */
export type ResourceKind = (typeof RESOURCE_KINDS)[number]

/** Actions the matrix distinguishes. Names are `<resource>.<verb>`. */
export const AUTHORIZATION_ACTIONS = [
  "workspace.settings",
  "member.invite",
  "member.remove",
  "project.create",
  "project.archive",
  "issue.write",
  "document.write",
  "entity.deleteOwn",
  "entity.deleteAny",
  "comment.write",
  "resource.view",
  "document.viewPrivate",
  "token.manageOwn",
  "token.manageAny",
] as const

/** One authorization action. */
export type AuthorizationAction = (typeof AUTHORIZATION_ACTIONS)[number]

/**
 * Every vocabulary above, keyed by name, so gates and tests can enumerate them
 * without a hand-maintained second list.
 */
export const VOCABULARIES = {
  ISSUE_STATUSES,
  ISSUE_TYPES,
  ISSUE_PRIORITIES,
  PROJECT_STATUSES,
  PROJECT_HEALTHS,
  DOCUMENT_SOURCES,
  DOCUMENT_NODE_KINDS,
  DOCUMENT_VISIBILITIES,
  REPO_DOCUMENT_LIFECYCLES,
  DOCUMENT_LINK_ROLES,
  MEMBER_ROLES,
  MEMBER_KINDS,
  RESOURCE_KINDS,
  AUTHORIZATION_ACTIONS,
} as const
