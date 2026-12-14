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

import { ISSUE_PRIORITIES, ISSUE_STATUSES } from "@matter/vocab"
import type { IssueDto } from "../contract/index.ts"

/** One status column/group, with the work items that belong to it. */
export interface IssueGroup {
  readonly status: string
  readonly issues: readonly IssueDto[]
}

/** Whether a work item is visible in the list (not trashed). */
function isVisible(issue: IssueDto): boolean {
  return issue.deletedAt === undefined
}

/**
 * Group visible work items by status, in vocabulary order; statuses the
 * vocabulary does not know follow alphabetically instead of disappearing.
 * @param issues - work items as the Host returned them.
 * @returns non-empty groups in display order.
 */
export function groupIssues(issues: readonly IssueDto[]): readonly IssueGroup[] {
  const buckets = new Map<string, IssueDto[]>()
  for (const issue of issues) {
    if (!isVisible(issue)) continue
    const bucket = buckets.get(issue.status)
    if (bucket === undefined) buckets.set(issue.status, [issue])
    else bucket.push(issue)
  }
  const known: readonly string[] = ISSUE_STATUSES
  const ordered = known.filter((status) => buckets.has(status))
  const extra = [...buckets.keys()].filter((status) => !known.includes(status)).sort()
  return [...ordered, ...extra].map((status) => ({ status, issues: buckets.get(status) ?? [] }))
}

/**
 * Count the work items the list shows.
 * @param issues - work items as the Host returned them.
 * @returns how many are not trashed.
 */
export function countIssues(issues: readonly IssueDto[]): number {
  return issues.filter(isVisible).length
}

/** Sort choices shared by the list and board views. */
export type IssueSort = "default" | "updated" | "priority" | "due"

/** Filter and sort state shared by the list and board views. */
export interface IssueFilterState {
  readonly query: string
  readonly status: string
  readonly priority: string
  readonly issueType: string
  readonly projectId: string
  readonly sort: IssueSort
}

/** Neutral state: every visible work item, in the Host's order. */
export const EMPTY_ISSUE_FILTERS: IssueFilterState = {
  query: "",
  status: "all",
  priority: "all",
  issueType: "all",
  projectId: "all",
  sort: "default",
}

/** Whether any filter differs from the neutral state. */
export function hasActiveIssueFilters(filters: IssueFilterState): boolean {
  return filters.query.trim() !== ""
    || filters.status !== "all"
    || filters.priority !== "all"
    || filters.issueType !== "all"
    || filters.projectId !== "all"
    || filters.sort !== "default"
}

/** Stable rank of a priority from urgent to absent. */
function priorityRank(priority: string | undefined): number {
  const index = ISSUE_PRIORITIES.indexOf((priority ?? "none") as typeof ISSUE_PRIORITIES[number])
  return index === -1 ? ISSUE_PRIORITIES.length : index
}

/**
 * Filter and order work items for both list and board views.
 * Keyword search covers the readable id and title only; it does not fetch
 * detail records or imply server-side full-text search.
 * @param issues - work items as the Host returned them.
 * @param filters - current filter and sort state.
 * @returns visible matching items in the selected order.
 */
export function selectIssues(
  issues: readonly IssueDto[],
  filters: IssueFilterState,
): readonly IssueDto[] {
  const needle = filters.query.trim().toLowerCase()
  const filtered = issues.filter((issue) => {
    if (!isVisible(issue)) return false
    if (needle !== ""
      && !issue.id.toLowerCase().includes(needle)
      && !issue.title.toLowerCase().includes(needle)) return false
    if (filters.status !== "all" && issue.status !== filters.status) return false
    if (filters.priority !== "all" && (issue.priority ?? "none") !== filters.priority) return false
    if (filters.issueType !== "all" && issue.issueType !== filters.issueType) return false
    if (filters.projectId !== "all" && (issue.projectId ?? "") !== filters.projectId) return false
    return true
  })
  if (filters.sort === "default") return filtered
  return [...filtered].sort((left, right) => {
    switch (filters.sort) {
      case "updated":
        return right.updatedAt - left.updatedAt
      case "priority":
        return priorityRank(left.priority) - priorityRank(right.priority)
      case "due": {
        if (left.dueDate === undefined && right.dueDate === undefined) return 0
        if (left.dueDate === undefined) return 1
        if (right.dueDate === undefined) return -1
        return left.dueDate.localeCompare(right.dueDate)
      }
      default:
        return 0
    }
  })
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
