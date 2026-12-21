/**
 * Pure view logic for the Matter tabs: grouping work items by status, mapping
 * vocabulary values to dictionary keys, and turning a Markdown projection into
 * simple blocks the detail page can render.
 *
 * No React: the views render what these functions return, and tests can cover
 * the rules without a DOM.
 *
 * @module @matter/ui-matter/client/domain
 */

import { ISSUE_PRIORITIES, ISSUE_STATUSES, ISSUE_TYPES } from "@matter/vocab"
import type { IssueDto } from "../contract/index.ts"
import type {
  CompletedPolicy,
  FilterCondition,
  IssueFilter,
  IssueGroupBy,
  IssueSort,
  IssueViewConfig,
  SortDirection,
} from "../views.ts"

/** One status/priority/type group, with the work items that belong to it. */
export interface IssueGroup {
  readonly key: string
  readonly issues: readonly IssueDto[]
}

/** Whether a work item is visible in the list (not trashed). */
function isVisible(issue: IssueDto): boolean {
  return issue.deletedAt === undefined
}

/** Known group values per field, in display order. */
const GROUP_VALUES: Readonly<Record<Exclude<IssueGroupBy, "none">, readonly string[]>> = {
  status: ISSUE_STATUSES,
  priority: ISSUE_PRIORITIES,
  type: ISSUE_TYPES,
}

/** Group key of one work item for the chosen field. */
function groupKeyOf(issue: IssueDto, by: IssueGroupBy): string {
  if (by === "priority") return issue.priority ?? "none"
  if (by === "type") return issue.issueType
  return issue.status
}

/**
 * Group visible work items by a field, keeping the field's vocabulary order;
 * unknown values follow alphabetically. Empty groups are included only when
 * requested.
 * @param issues - work items as the Host returned them.
 * @param by - field to group by; "none" returns a single unlabeled group.
 * @param showEmpty - include vocabulary groups that have no work items.
 * @returns groups in display order.
 */
export function groupIssuesBy(
  issues: readonly IssueDto[],
  by: IssueGroupBy = "status",
  showEmpty = false,
): readonly IssueGroup[] {
  const visible = issues.filter(isVisible)
  if (by === "none") {
    return visible.length === 0 && !showEmpty ? [] : [{ key: "", issues: visible }]
  }
  const known = GROUP_VALUES[by]
  const buckets = new Map<string, IssueDto[]>()
  for (const issue of visible) {
    const key = groupKeyOf(issue, by)
    const bucket = buckets.get(key)
    if (bucket === undefined) buckets.set(key, [issue])
    else bucket.push(issue)
  }
  const ordered = known.filter((key) => showEmpty || buckets.has(key))
  const extra = [...buckets.keys()].filter((key) => !known.includes(key)).sort()
  return [...ordered, ...extra].map((key) => ({ key, issues: buckets.get(key) ?? [] }))
}

/**
 * Group visible work items by status.
 * @param issues - work items as the Host returned them.
 * @returns non-empty status groups in vocabulary order.
 */
export function groupIssues(issues: readonly IssueDto[]): readonly IssueGroup[] {
  return groupIssuesBy(issues, "status", false)
}

/**
 * Count the work items the list shows.
 * @param issues - work items as the Host returned them.
 * @returns how many are not trashed.
 */
export function countIssues(issues: readonly IssueDto[]): number {
  return issues.filter(isVisible).length
}

/**
 * Filter work items by whitespace-separated, case-insensitive query terms
 * (all terms must match). Matches id, title and labels; an empty query returns
 * every item unchanged.
 * @param issues - work items to search.
 * @param query - raw search text.
 * @returns matching work items in input order.
 */
export function searchIssues(issues: readonly IssueDto[], query: string): readonly IssueDto[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter((term) => term.length > 0)
  if (terms.length === 0) return [...issues]
  return issues.filter((issue) => {
    const haystack = [issue.id, issue.title, ...(issue.labels ?? [])].join(" ").toLowerCase()
    return terms.every((term) => haystack.includes(term))
  })
}

/** Match a scalar field value (status/priority/type/title) against a condition. */
function matchScalar(actual: string, condition: FilterCondition): boolean {
  const expected = condition.value ?? ""
  switch (condition.op) {
    case "is":
    case "eq": return actual === expected
    case "is_not":
    case "neq": return actual !== expected
    case "is_empty": return actual === ""
    case "is_not_empty": return actual !== ""
    case "contains": return actual.toLowerCase().includes(expected.toLowerCase())
    default: return false
  }
}

/** Match a labels array against a condition. */
function matchLabels(labels: readonly string[], condition: FilterCondition): boolean {
  const expected = (condition.value ?? "").trim().toLowerCase()
  switch (condition.op) {
    case "contains": return expected !== "" && labels.some((label) => label.toLowerCase().includes(expected))
    case "is_empty": return labels.length === 0
    case "is_not_empty": return labels.length > 0
    default: return false
  }
}

/** Evaluate one filter condition against one work item. */
function conditionMatches(issue: IssueDto, condition: FilterCondition): boolean {
  switch (condition.field) {
    case "status": return matchScalar(issue.status, condition)
    case "priority": return matchScalar(issue.priority ?? "none", condition)
    case "type": return matchScalar(issue.issueType, condition)
    case "labels": return matchLabels(issue.labels ?? [], condition)
    case "title": return matchScalar(issue.title, condition)
    case "milestone": return matchScalar(issue.milestoneId ?? issue.milestone ?? "", condition)
    default: return false
  }
}

/**
 * Apply a view's filter conditions (combined with all/any logic).
 * @param issues - work items to filter.
 * @param filter - condition set and logic.
 * @returns matching work items in input order.
 */
export function filterIssues(issues: readonly IssueDto[], filter: IssueFilter): readonly IssueDto[] {
  if (filter.conditions.length === 0) return [...issues]
  return issues.filter((issue) => filter.logic === "or"
    ? filter.conditions.some((condition) => conditionMatches(issue, condition))
    : filter.conditions.every((condition) => conditionMatches(issue, condition)))
}

/**
 * Keep or drop completed (done) work items according to the view policy.
 * @param issues - work items to filter.
 * @param policy - all / hide / only completed.
 * @returns filtered work items in input order.
 */
export function applyCompletedPolicy(issues: readonly IssueDto[], policy: CompletedPolicy): readonly IssueDto[] {
  if (policy === "all") return [...issues]
  if (policy === "hide") return issues.filter((issue) => issue.status !== "done")
  return issues.filter((issue) => issue.status === "done")
}

/** Sort rank of a priority value (highest first). */
const PRIORITY_ORDER: Readonly<Record<string, number>> = { p0: 0, p1: 1, p2: 2, p3: 3, none: 4 }

/** Compare two optional strings, keeping missing values last in both directions. */
function compareOptional(
  left: string | undefined,
  right: string | undefined,
  compare: (a: string, b: string) => number,
  direction: SortDirection,
): number {
  if (left === undefined && right === undefined) return 0
  if (left === undefined) return 1
  if (right === undefined) return -1
  return (direction === "desc" ? -1 : 1) * compare(left, right)
}

/**
 * Sort work items by a view sort field. Ties keep input order; missing due
 * dates stay last in both directions.
 * @param issues - work items to sort.
 * @param sort - sort field.
 * @param direction - ascending or descending.
 * @returns sorted copy.
 */
export function sortIssues(
  issues: readonly IssueDto[],
  sort: IssueSort,
  direction: SortDirection = "asc",
): readonly IssueDto[] {
  const sorted = [...issues]
  const factor = direction === "desc" ? -1 : 1
  if (sort === "priority") {
    sorted.sort((left, right) => factor * ((PRIORITY_ORDER[left.priority ?? "none"] ?? 4) - (PRIORITY_ORDER[right.priority ?? "none"] ?? 4)))
  } else if (sort === "created") {
    sorted.sort((left, right) => factor * (left.createdAt - right.createdAt))
  } else if (sort === "updated") {
    sorted.sort((left, right) => factor * (left.updatedAt - right.updatedAt))
  } else if (sort === "due") {
    sorted.sort((left, right) => compareOptional(left.dueDate, right.dueDate, (a, b) => a.localeCompare(b), direction))
  } else if (sort === "title") {
    sorted.sort((left, right) => factor * left.title.localeCompare(right.title))
  }
  return sorted
}

/**
 * Apply one view's visibility, filter, completed policy and search text.
 * @param issues - all work items from the source.
 * @param view - active view settings.
 * @returns visible work items in input order.
 */
export function applyIssueView(
  issues: readonly IssueDto[],
  view: Pick<IssueViewConfig, "filter" | "completed" | "query">,
): readonly IssueDto[] {
  const visible = issues.filter(isVisible)
  const filtered = filterIssues(visible, view.filter)
  const completed = applyCompletedPolicy(filtered, view.completed)
  return searchIssues(completed, view.query)
}

/** Dictionary key for a status value. */
export function statusLabelKey(status: string): string {
  return `status_${status}`
}

/** Dictionary key for a priority value; `undefined` reads as none. */
export function priorityLabelKey(priority?: string): string {
  return `priority_${priority ?? "none"}`
}

/** Dictionary key for an issue type value. */
export function typeLabelKey(type: string): string {
  return `type_${type}`
}

/** Dictionary key for a document link role. */
export function roleLabelKey(role: string): string {
  return `role_${role.replace(/-/g, "_")}`
}

/** Visual tone of a priority chip. */
export type PriorityTone = "high" | "medium" | "low" | "none"

/**
 * Map a priority value to its chip tone.
 * @param priority - `p0`–`p3`, `none`, or absent.
 * @returns the tone name.
 */
export function priorityTone(priority?: string): PriorityTone {
  switch (priority) {
    case "p0":
    case "p1":
      return "high"
    case "p2":
      return "medium"
    case "p3":
      return "low"
    default:
      return "none"
  }
}

/**
 * Stable tone slot (0–5) for a free-form label dot; the same label always
 * gets the same slot.
 * @param label - label text.
 * @returns the tone slot.
 */
export function labelTone(label: string): number {
  let hash = 0
  for (let index = 0; index < label.length; index += 1) {
    hash = (hash * 31 + label.charCodeAt(index)) >>> 0
  }
  return hash % 6
}

/** One simple Markdown block the detail page can render without a parser. */
export type MarkdownBlock =
  | { readonly kind: "heading"; readonly level: number; readonly text: string }
  | { readonly kind: "paragraph"; readonly text: string }
  | { readonly kind: "list"; readonly ordered: boolean; readonly items: readonly string[] }
  | { readonly kind: "code"; readonly text: string }

/** Strip the inline markers the plain-text renderer does not style. */
function inline(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
}

/** Whether a line opens a block other than a paragraph. */
function opensBlock(line: string): boolean {
  return line.trimStart().startsWith("```")
    || /^#{1,6}\s+/.test(line)
    || /^\s*[-*+]\s+/.test(line)
    || /^\s*\d+[.)]\s+/.test(line)
}

/**
 * Split a Markdown projection into simple blocks: headings, paragraphs, one
 * level of lists, and fenced code. Unsupported syntax passes through as text.
 * @param markdown - the issue's Markdown projection.
 * @returns blocks in source order.
 */
export function markdownBlocks(markdown: string): readonly MarkdownBlock[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n")
  const blocks: MarkdownBlock[] = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index] ?? ""
    if (line.trim() === "") {
      index += 1
      continue
    }
    if (line.trimStart().startsWith("```")) {
      const code: string[] = []
      index += 1
      while (index < lines.length && !(lines[index] ?? "").trimStart().startsWith("```")) {
        code.push(lines[index] ?? "")
        index += 1
      }
      if (index < lines.length) index += 1
      blocks.push({ kind: "code", text: code.join("\n") })
      continue
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading !== null) {
      blocks.push({ kind: "heading", level: Math.min(String(heading[1]).length, 4), text: inline(String(heading[2]).trim()) })
      index += 1
      continue
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = []
      while (index < lines.length) {
        const item = /^\s*[-*+]\s+(.*)$/.exec(lines[index] ?? "")
        if (item === null) break
        items.push(inline(String(item[1]).trim()))
        index += 1
      }
      blocks.push({ kind: "list", ordered: false, items })
      continue
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = []
      while (index < lines.length) {
        const item = /^\s*\d+[.)]\s+(.*)$/.exec(lines[index] ?? "")
        if (item === null) break
        items.push(inline(String(item[1]).trim()))
        index += 1
      }
      blocks.push({ kind: "list", ordered: true, items })
      continue
    }
    const paragraph: string[] = []
    while (index < lines.length) {
      const current = lines[index] ?? ""
      if (current.trim() === "" || opensBlock(current)) break
      paragraph.push(current.trim())
      index += 1
    }
    if (paragraph.length > 0) blocks.push({ kind: "paragraph", text: inline(paragraph.join(" ")) })
  }
  return blocks
}

/** Narrowest detail column, in CSS pixels: a label column and a value still read side by side. */
export const DETAIL_WIDTH_MIN = 320
/** Widest detail column, in CSS pixels: the plugin page's content cap. */
export const DETAIL_WIDTH_MAX = 960
/** Detail width before a user chooses a tier: fill up to the cap. */
export const DETAIL_WIDTH_DEFAULT = DETAIL_WIDTH_MAX

/** Named width tiers shown in the detail display settings. */
export const DETAIL_WIDTH_TIERS = ["narrow", "standard", "wide"] as const

/** One named detail width tier. */
export type DetailWidthTier = (typeof DETAIL_WIDTH_TIERS)[number]

/** Preferred column width for each named tier, in CSS pixels. */
export const DETAIL_WIDTH_TIER_PIXELS: Readonly<Record<DetailWidthTier, number>> = {
  narrow: 480,
  standard: 720,
  wide: DETAIL_WIDTH_MAX,
}

/** Tier used when no valid preference is stored. */
export const DETAIL_WIDTH_DEFAULT_TIER: DetailWidthTier = "wide"

/**
 * Normalize a stored tier value; anything unknown falls to the default tier.
 * @param raw - stored tier string or any other value.
 * @returns a valid tier.
 */
export function normalizeDetailWidthTier(raw: unknown): DetailWidthTier {
  return typeof raw === "string" && (DETAIL_WIDTH_TIERS as readonly string[]).includes(raw)
    ? raw as DetailWidthTier
    : DETAIL_WIDTH_DEFAULT_TIER
}

/**
 * Map a legacy numeric width preference onto the nearest named tier.
 * @param width - previously stored pixel preference.
 * @returns the nearest tier.
 */
export function detailWidthTierFromPixels(width: number): DetailWidthTier {
  if (!Number.isFinite(width) || width <= 0) return DETAIL_WIDTH_DEFAULT_TIER
  if (width <= (DETAIL_WIDTH_TIER_PIXELS.narrow + DETAIL_WIDTH_TIER_PIXELS.standard) / 2) return "narrow"
  if (width <= (DETAIL_WIDTH_TIER_PIXELS.standard + DETAIL_WIDTH_TIER_PIXELS.wide) / 2) return "standard"
  return "wide"
}

/** One detail column's resize bounds and the width drawn. */
export interface DetailWidthGeometry {
  readonly min: number
  readonly max: number
  readonly width: number
}

/**
 * Fit the detail column to the room it has, as the Files navigator fits its
 * row: the preference is clamped between the minimum and the room, capped at
 * the content cap, and stays as asked for a wider pane later.
 * @param available - the scroll area's content width in CSS pixels; `undefined` before it is measured.
 * @param preference - the user's width preference.
 * @returns resize bounds and the width drawn.
 */
export function detailWidthGeometry(available: number | undefined, preference: number): DetailWidthGeometry {
  const preferred = Math.min(Math.max(preference, DETAIL_WIDTH_MIN), DETAIL_WIDTH_MAX)
  if (available === undefined) return { min: DETAIL_WIDTH_MIN, max: DETAIL_WIDTH_MAX, width: preferred }
  const max = Math.max(0, Math.min(available, DETAIL_WIDTH_MAX))
  const min = Math.min(DETAIL_WIDTH_MIN, max)
  return { min, max, width: Math.min(Math.max(preferred, min), max) }
}
