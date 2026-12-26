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

/**
 * System label color keys. Labels store the key, never a hex value, so the
 * client maps one palette onto light and dark themes with consistent contrast.
 */
export const LABEL_COLORS = [
  "gray", "red", "orange", "amber", "yellow", "lime", "green", "teal",
  "cyan", "blue", "indigo", "purple", "pink", "rose", "brown", "slate",
] as const

/** One system label color key. */
export type LabelColor = (typeof LABEL_COLORS)[number]

/** Workspace-defined custom work-item property types. */
export const ISSUE_PROPERTY_TYPES = ["text", "number", "date", "select", "multi", "checkbox", "url", "person", "relation"] as const

/** One custom work-item property type. */
export type IssuePropertyType = (typeof ISSUE_PROPERTY_TYPES)[number]

/**
 * Project workflow status. `archived` is no longer a status: rows written before
 * layout version 10 keep reading it as a legacy value until they are unarchived.
 */
export const PROJECT_STATUSES = ["planned", "active", "paused", "completed", "canceled"] as const

/** One project workflow status. */
export type ProjectStatus = (typeof PROJECT_STATUSES)[number]

/**
 * Confidence / granularity of a project plan date. The stored civil date is the
 * period's first day; the resolution keeps display and range queries honest.
 */
export const PROJECT_DATE_RESOLUTIONS = ["year", "half_year", "quarter", "month", "day"] as const

/** One project plan date resolution. */
export type ProjectDateResolution = (typeof PROJECT_DATE_RESOLUTIONS)[number]

/** Project health, shown beside the status without changing it. */
export const PROJECT_HEALTHS = ["on-track", "at-risk", "off-track"] as const

/** One project health value. */
export type ProjectHealth = (typeof PROJECT_HEALTHS)[number]

/** How often a project expects a progress update; `off` disables stale hints. */
export const PROJECT_UPDATE_CADENCES = ["off", "weekly", "biweekly", "monthly"] as const

/** One project update cadence. */
export type ProjectUpdateCadence = (typeof PROJECT_UPDATE_CADENCES)[number]

/** View layouts shared by project views, work-item views and saved views. */
export const VIEW_TYPES = ["list", "board", "timeline"] as const

/** One view layout. */
export type ViewType = (typeof VIEW_TYPES)[number]

/**
 * Whether a value is a known view layout.
 * @param value - candidate layout string.
 * @returns whether it belongs to the view-type vocabulary.
 */
export function isViewType(value: unknown): value is ViewType {
  return typeof value === "string" && (VIEW_TYPES as readonly string[]).includes(value)
}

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

/** Visibility a document can take. Only `private` narrows read access; `workspace` is the default. */
export const DOCUMENT_VISIBILITIES = ["workspace", "private"] as const

/** One document visibility. */
export type DocumentVisibility = (typeof DOCUMENT_VISIBILITIES)[number]

/**
 * Document status lifecycle, aligned with DSH Agent Notes. `proposed` is the
 * default for new Matter documents; repository documents derive it from their
 * folder while `.agents/notes/` maps directly and `docs/` maps to `implemented`.
 */
export const DOCUMENT_STATUSES = ["proposed", "implemented", "rejected", "archived"] as const

/** One document status. */
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number]

/** Where an explicit entity relation came from. */
export const ENTITY_RELATION_ORIGINS = ["manual", "legacy_parent", "sync"] as const

/** One entity relation origin. */
export type EntityRelationOrigin = (typeof ENTITY_RELATION_ORIGINS)[number]

/** Default relation type for explicit document-to-document links; relation types stay data-driven. */
export const DEFAULT_ENTITY_RELATION_TYPE = "related"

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

/**
 * Outcome of resolving one content reference for a reader. The same set is used
 * by the host projection, the API failure states and the client rendering:
 * `ok` — the target is visible and the anchor resolves;
 * `target-deleted` — the target row was soft-deleted;
 * `anchor-invalid` — the target exists but the referenced block or heading did not survive;
 * `unavailable` — the target is absent or the reader may not see it (never distinguished);
 * `source-unavailable` — the target is visible but its content cannot be read right now.
 */
export const REFERENCE_STATES = [
  "ok",
  "target-deleted",
  "anchor-invalid",
  "unavailable",
  "source-unavailable",
] as const

/** One content-reference resolution state. */
export type ReferenceState = (typeof REFERENCE_STATES)[number]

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
export const RESOURCE_KINDS = ["workspace", "project", "issue", "document", "session", "channel"] as const

/** One resource family. */
export type ResourceKind = (typeof RESOURCE_KINDS)[number]

/**
 * Roles a member can hold on one Agent Channel.
 *
 * These are resource-level roles, not workspace roles: the workspace role is
 * the upper bound, and a channel participant role can only narrow what the
 * member may do inside that channel.
 */
export const CHANNEL_PARTICIPANT_ROLES = ["owner", "worker", "observer"] as const

/** One Agent Channel participant role. */
export type ChannelParticipantRole = (typeof CHANNEL_PARTICIPANT_ROLES)[number]

/**
 * Roles a member can hold on one team.
 *
 * Team membership narrows visibility of team-private resources; a lead may
 * manage the team and its roster. Workspace roles remain the upper bound.
 */
export const TEAM_ROLES = ["lead", "member"] as const

/** One team member role. */
export type TeamRole = (typeof TEAM_ROLES)[number]

/** Visibility of a team inside its workspace. */
export const TEAM_VISIBILITIES = ["workspace", "private"] as const

/** One team visibility. */
export type TeamVisibility = (typeof TEAM_VISIBILITIES)[number]

/** Actions the matrix distinguishes. Names are `<resource>.<verb>`. */
export const AUTHORIZATION_ACTIONS = [
  "workspace.settings",
  "member.invite",
  "member.remove",
  "member.setRole",
  "member.setStatus",
  "project.create",
  "project.write",
  "project.archive",
  "issue.write",
  "document.write",
  "entity.deleteOwn",
  "entity.deleteAny",
  "comment.write",
  "resource.view",
  "document.viewPrivate",
  "channel.read",
  "channel.post",
  "channel.manage",
  "team.create",
  "team.manageOwn",
  "team.manageAny",
  "team.archive",
  "token.manageOwn",
  "token.manageAny",
  "identity.manageOwn",
  "identity.manageAny",
] as const

/** One authorization action. */
export type AuthorizationAction = (typeof AUTHORIZATION_ACTIONS)[number]

/**
 * Capability scopes that are not business authorization actions.
 *
 * These narrow a personal access token to one non-domain operation surface.
 * `channel.work` permits only the worker control plane; it never grants a
 * channel read or post action.
 */
export const TOKEN_CAPABILITY_SCOPES = ["channel.work"] as const

/** One capability-only token scope. */
export type TokenCapabilityScope = (typeof TOKEN_CAPABILITY_SCOPES)[number]

/**
 * Every value a personal access token may carry in `scopes`.
 *
 * Business scopes use the authorization action vocabulary directly; the worker
 * control plane adds its capability scope. An empty scope list keeps the
 * historical meaning: the token carries the full role.
 */
export const TOKEN_SCOPES = [...AUTHORIZATION_ACTIONS, ...TOKEN_CAPABILITY_SCOPES] as const

/** One token scope. */
export type TokenScope = (typeof TOKEN_SCOPES)[number]

/**
 * Check whether a value is a known token scope.
 * @param value - candidate scope string.
 * @returns whether it belongs to the token scope vocabulary.
 */
export function isTokenScope(value: unknown): value is TokenScope {
  return typeof value === "string" && (TOKEN_SCOPES as readonly string[]).includes(value)
}

/**
 * Every vocabulary above, keyed by name, so gates and tests can enumerate them
 * without a hand-maintained second list.
 */
export const VOCABULARIES = {
  ISSUE_STATUSES,
  ISSUE_TYPES,
  ISSUE_PRIORITIES,
  LABEL_COLORS,
  PROJECT_STATUSES,
  PROJECT_DATE_RESOLUTIONS,
  PROJECT_HEALTHS,
  PROJECT_UPDATE_CADENCES,
  VIEW_TYPES,
  DOCUMENT_SOURCES,
  DOCUMENT_NODE_KINDS,
  DOCUMENT_VISIBILITIES,
  DOCUMENT_STATUSES,
  ENTITY_RELATION_ORIGINS,
  REPO_DOCUMENT_LIFECYCLES,
  DOCUMENT_LINK_ROLES,
  REFERENCE_STATES,
  MEMBER_ROLES,
  MEMBER_KINDS,
  RESOURCE_KINDS,
  CHANNEL_PARTICIPANT_ROLES,
  TEAM_ROLES,
  TEAM_VISIBILITIES,
  AUTHORIZATION_ACTIONS,
  TOKEN_CAPABILITY_SCOPES,
  TOKEN_SCOPES,
} as const

/**
 * Canonical issue property keys shared by the Matter domain, DSH issue docs,
 * GitHub Issues and the issue side of GitHub PR references.
 */
export const ISSUE_PROPERTY_KEYS = [
  "title",
  "status",
  "issueType",
  "priority",
  "kind",
  "areas",
  "labels",
  "milestone",
  "milestoneId",
  "startDate",
  "dueDate",
  "projectId",
  "parentId",
  "assignees",
] as const

/** One canonical issue property key. */
export type IssuePropertyKey = (typeof ISSUE_PROPERTY_KEYS)[number]

/**
 * Outcome of one GitHub Issue field alignment decision. `projected` maps to a
 * native field or existing label, `matter-only` stays local by design, and
 * `deferred` is a planned Git-side projection not implemented yet.
 */
export type IssuePropertyGithubAlignment =
  | "projected"
  | "projected-label"
  | "projected-dual"
  | "matter-only"
  | "deferred"

/**
 * Field ownership matrix for GitHub Issue mirroring. It covers every canonical
 * issue property key so adding a field without a decision fails the vocab
 * contract test.
 */
export const ISSUE_GITHUB_FIELD_ALIGNMENT: Readonly<Record<IssuePropertyKey, IssuePropertyGithubAlignment>> = {
  title: "projected",
  status: "projected",
  issueType: "projected-label",
  priority: "projected-label",
  kind: "matter-only",
  areas: "projected-label",
  labels: "projected-label",
  milestone: "deferred",
  milestoneId: "matter-only",
  startDate: "matter-only",
  dueDate: "matter-only",
  projectId: "matter-only",
  parentId: "deferred",
  assignees: "projected-dual",
}

/**
 * Normalize a priority written by Matter, GitHub labels, or DSH issue docs.
 * DSH frontmatter uses P0–P3 while Matter values and GitHub label suffixes use p0–p3.
 * @param value - raw priority value.
 * @returns the canonical priority, or undefined for unknown values.
 */
export function normalizeIssuePriority(value: unknown): IssuePriority | undefined {
  if (typeof value !== "string") return undefined
  const normalized = value.trim().toLowerCase()
  if (normalized === "") return undefined
  return ISSUE_PRIORITIES.find(candidate => candidate === normalized)
}

/**
 * Render a canonical priority for DSH issue frontmatter (P0–P3).
 * @param priority - canonical priority.
 * @returns the DSH value, or undefined for none/unknown.
 */
export function canonicalPriorityToDsh(priority: IssuePriority | undefined): string | undefined {
  const normalized = normalizeIssuePriority(priority)
  return normalized === undefined || normalized === "none" ? undefined : normalized.toUpperCase()
}

/**
 * Map a canonical issue type to the native GitHub Issue Type title.
 * @param type - canonical type.
 * @returns GitHub title or undefined for unknown values.
 */
export function githubIssueTypeOf(type: string): "Feature" | "Bug" | "Task" | undefined {
  switch (type) {
    case "feature": return "Feature"
    case "bug": return "Bug"
    case "task": return "Task"
    default: return undefined
  }
}

/**
 * Map a GitHub native Issue Type title back to the canonical enum.
 * @param value - GitHub type title (case-insensitive).
 * @returns canonical type or undefined for unknown values.
 */
export function issueTypeFromGithub(value: unknown): IssueType | undefined {
  if (typeof value !== "string") return undefined
  const normalized = value.trim().toLowerCase()
  return ISSUE_TYPES.find(candidate => candidate === normalized)
}

/**
 * Map a Matter status to GitHub issue state and state_reason.
 * @param status - canonical status.
 * @returns GitHub state pair.
 */
export function githubIssueStateOf(status: IssueStatus): {
  readonly state: "open" | "closed"
  readonly stateReason?: "completed" | "not_planned" | "duplicate"
} {
  if (status === "done") return { state: "closed", stateReason: "completed" }
  if (status === "canceled") return { state: "closed", stateReason: "not_planned" }
  if (status === "duplicate") return { state: "closed", stateReason: "duplicate" }
  return { state: "open" }
}

/**
 * Map GitHub issue state and state_reason to a canonical Matter status.
 * GitHub "open" cannot distinguish backlog/todo/in_progress/in_review, so it
 * maps to todo unless a Project Status mapping supplies a finer value.
 * @param state - GitHub issue state.
 * @param stateReason - GitHub state_reason.
 * @returns canonical status or undefined for unknown pairs.
 */
export function issueStatusFromGithub(state: unknown, stateReason?: unknown): IssueStatus | undefined {
  if (state === "open") return "todo"
  if (state !== "closed") return undefined
  if (stateReason === "completed") return "done"
  if (stateReason === "not_planned") return "canceled"
  if (stateReason === "duplicate") return "duplicate"
  return undefined
}

/**
 * Compose the GitHub issue labels from canonical Matter fields using the labels
 * this repository already defines: the issue-type labels (`enhancement` /
 * `bug` / `task`), `area/*`, `priority/p0`–`priority/p3`, and free labels.
 * @param input - canonical issueType/areas/priority/labels.
 * @returns unique labels in deterministic order.
 */
export function githubIssueLabelsOf(input: {
  readonly issueType?: string
  readonly areas?: readonly string[]
  readonly labels?: readonly string[]
  readonly priority?: string
}): string[] {
  const out: string[] = []
  const typeLabel = githubIssueTypeLabelOf(input.issueType)
  if (typeLabel !== undefined) out.push(typeLabel)
  for (const area of input.areas ?? []) {
    if (area === "") continue
    out.push(area.startsWith("area/") ? area : `area/${area}`)
  }
  const priority = normalizeIssuePriority(input.priority)
  if (priority !== undefined && priority !== "none") out.push(`priority/${priority}`)
  for (const label of input.labels ?? []) {
    if (label !== "") out.push(label)
  }
  return [...new Set(out)]
}

/**
 * Map a canonical issue type to the label this repository already uses on
 * GitHub issues. `feature` uses GitHub's default `enhancement` label so no new
 * label is required.
 * @param type - canonical issue type.
 * @returns existing label name, or undefined for an unknown type.
 */
export function githubIssueTypeLabelOf(type: string | undefined): string | undefined {
  if (type === "feature") return "enhancement"
  if (type === "bug") return "bug"
  if (type === "task") return "task"
  return undefined
}

/**
 * Map an existing GitHub issue label back to the canonical issue type.
 * @param label - GitHub label name.
 * @returns canonical issue type, or undefined for a non-type label.
 */
export function issueTypeFromGithubLabel(label: unknown): IssueType | undefined {
  if (typeof label !== "string") return undefined
  const normalized = label.trim().toLowerCase()
  if (normalized === "enhancement") return "feature"
  if (normalized === "bug") return "bug"
  if (normalized === "task") return "task"
  return undefined
}

/**
 * Split GitHub issue labels into canonical issueType/kind/areas/priority and
 * plain labels. The type labels are the repository's existing `enhancement` /
 * `bug` / `task`; `priority/p0`–`priority/p3` are the repository's priority
 * labels. Legacy `p0`–`p3` and `kind/*` labels remain accepted on import for
 * compatibility, but are not emitted by the projection.
 * @param labels - GitHub labels.
 * @returns canonical split.
 */
export function splitGithubIssueLabels(labels: readonly string[]): {
  readonly issueType?: IssueType
  readonly kind?: string
  readonly areas: readonly string[]
  readonly priority?: IssuePriority
  readonly labels: readonly string[]
} {
  let issueType: IssueType | undefined
  let kind: string | undefined
  let priority: IssuePriority | undefined
  const areas: string[] = []
  const rest: string[] = []
  for (const label of labels) {
    const type = issueTypeFromGithubLabel(label)
    if (type !== undefined) {
      if (issueType === undefined) issueType = type
      else rest.push(label)
      continue
    }
    if (label.startsWith("kind/") && label.length > 5 && kind === undefined) {
      kind = label.slice(5)
      continue
    }
    if (label.startsWith("area/") && label.length > 5) {
      areas.push(label.slice(5))
      continue
    }
    const priorityValue = label.startsWith("priority/") ? label.slice("priority/".length) : label
    const normalized = normalizeIssuePriority(priorityValue)
    if (normalized !== undefined && normalized !== "none" && priority === undefined) {
      priority = normalized
      continue
    }
    rest.push(label)
  }
  return {
    ...(issueType === undefined ? {} : { issueType }),
    ...(kind === undefined ? {} : { kind }),
    areas,
    ...(priority === undefined ? {} : { priority }),
    labels: rest,
  }
}
