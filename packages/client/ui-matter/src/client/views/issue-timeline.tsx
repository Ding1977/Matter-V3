/**
 * Work-item timeline adapters shared by the global issue workspace and the
 * project-scoped work-item tab. One place turns `IssueDto` rows into timeline
 * entries, groups, unscheduled drawer items and milestone reference markers so
 * both surfaces render and configure the timeline identically.
 *
 * @module @matter/ui-matter/client/views/issue-timeline
 */

import type { ReactNode } from "react"
import type { IssueDto, ProjectMilestoneDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import type { DisplayProperties } from "../views.ts"
import { priorityLabelKey, statusLabelKey, typeLabelKey, type IssueGroup } from "../domain/index.ts"
import { civilDay } from "../timeline-model.ts"
import type {
  TimelineEntry,
  TimelineGroup,
  TimelineReferenceMarker,
  TimelineUnscheduledItem,
} from "./TimelineView.tsx"
import { PriorityIcon, StatusIcon } from "./icons.tsx"
import workspaceCss from "./workspace.module.css"

/** Bar tone for a work-item status. */
export function issueStatusTone(status: string): string {
  switch (status) {
    case "in_progress":
    case "in_review": return "active"
    case "done": return "completed"
    case "canceled":
    case "duplicate": return "canceled"
    default: return "planned"
  }
}

/** Compact M/D timestamp matching the work-item list. */
function shortStamp(ms: number): string {
  if (!Number.isFinite(ms)) return ""
  const date = new Date(ms)
  return `${String(date.getMonth() + 1)}/${String(date.getDate())}`
}

/** The visible work-item title, with the untitled fallback. */
export function issueDisplayTitle(issue: IssueDto, t: Translate): string {
  return issue.title.trim() === "" ? t("untitledIssue") : issue.title
}

/**
 * Convert one work item into a timeline entry. Status drives the bar tone and
 * left icon; display property switches govern labels, type, due date and stamps.
 * @param issue - work item to draw.
 * @param properties - trailing-property visibility for the active view.
 * @param t - dictionary lookup.
 * @returns timeline entry with optional dates.
 */
export function issueTimelineEntry(
  issue: IssueDto,
  properties: DisplayProperties,
  t: Translate,
  options?: { readonly reschedulable?: boolean },
): TimelineEntry {
  const title = issueDisplayTitle(issue, t)
  const subtitleParts = [issue.id, t(statusLabelKey(issue.status))]
  if (issue.priority !== undefined && issue.priority !== "none") subtitleParts.push(t(priorityLabelKey(issue.priority)))
  const badges: ReactNode[] = []
  if (properties.labels) {
    for (const label of (issue.labels ?? []).slice(0, 2)) {
      badges.push(
        <span key={`label:${label}`} className={workspaceCss.labelChip} title={label}>
          <span className={workspaceCss.labelText}>{label}</span>
        </span>,
      )
    }
  }
  if (properties.type) {
    badges.push(<span key="type" className={workspaceCss.labelChip}>{t(typeLabelKey(issue.issueType))}</span>)
  }
  if (properties.due && issue.dueDate !== undefined) {
    badges.push(
      <span key="due" className={workspaceCss.dueDate} title={`${t("field_due")}: ${issue.dueDate}`}>
        {issue.dueDate}
      </span>,
    )
  }
  if (properties.created) {
    badges.push(<span key="created" className={workspaceCss.timestamp}>{shortStamp(issue.createdAt)}</span>)
  }
  if (properties.updated) {
    badges.push(<span key="updated" className={workspaceCss.timestamp}>{shortStamp(issue.updatedAt)}</span>)
  }
  const barLabel = properties.due && issue.dueDate !== undefined ? issue.dueDate : undefined
  const rangeLabel = [issue.startDate, issue.dueDate]
    .filter((value): value is string => value !== undefined && value !== "")
    .join(" → ")
  return {
    id: issue.id,
    title,
    subtitle: subtitleParts.join(" · "),
    icon: (
      <span className={workspaceCss.statusMark} data-status={issue.status} title={t(statusLabelKey(issue.status))}>
        <StatusIcon status={issue.status} />
      </span>
    ),
    ...(badges.length === 0 ? {} : { badges: <>{badges}</> }),
    ...(issue.startDate === undefined ? {} : { startDate: issue.startDate }),
    ...(issue.dueDate === undefined ? {} : { endDate: issue.dueDate }),
    progress: null,
    tone: issueStatusTone(issue.status),
    ...(barLabel === undefined ? {} : { barLabel }),
    barTitle: rangeLabel === "" ? title : `${issue.id} · ${rangeLabel}`,
    ...(options?.reschedulable === undefined ? {} : { reschedulable: options.reschedulable }),
  }
}

/**
 * Convert grouped work-item groups into timeline groups.
 * @param groups - grouped visible items in display order.
 * @param labelOf - group key to localized heading.
 * @param properties - trailing-property visibility.
 * @param t - dictionary lookup.
 * @returns timeline groups with unlabeled single group mapped to a synthetic id.
 */
export function issueTimelineGroups(
  groups: readonly IssueGroup[],
  labelOf: (key: string) => string,
  properties: DisplayProperties,
  t: Translate,
  options?: { readonly reschedulable?: (issue: IssueDto) => boolean },
): readonly TimelineGroup[] {
  const entriesOf = (issues: readonly IssueDto[]): readonly TimelineEntry[] => {
    const ids = new Set(issues.map(issue => issue.id))
    const childrenByParent = new Map<string, IssueDto[]>()
    const roots: IssueDto[] = []
    for (const issue of issues) {
      if (issue.parentId !== undefined && issue.parentId !== issue.id && ids.has(issue.parentId)) {
        const siblings = childrenByParent.get(issue.parentId)
        if (siblings === undefined) childrenByParent.set(issue.parentId, [issue])
        else siblings.push(issue)
      } else {
        roots.push(issue)
      }
    }
    const visited = new Set<string>()
    const build = (issue: IssueDto): TimelineEntry => {
      visited.add(issue.id)
      const entry = issueTimelineEntry(issue, properties, t, {
        ...(options?.reschedulable === undefined ? {} : { reschedulable: options.reschedulable(issue) }),
      })
      const children = (childrenByParent.get(issue.id) ?? []).filter(child => !visited.has(child.id))
      if (children.length === 0) return entry
      return { ...entry, children: children.map(child => build(child)) }
    }
    const entries: TimelineEntry[] = []
    for (const root of roots) {
      if (!visited.has(root.id)) entries.push(build(root))
    }
    // Cycles without a root still render once instead of disappearing.
    for (const issue of issues) {
      if (!visited.has(issue.id)) entries.push(build(issue))
    }
    return entries
  }
  return groups.map(group => ({
    id: group.key === "" ? "all" : group.key,
    title: group.key === "" ? "" : labelOf(group.key),
    count: group.issues.length,
    entries: entriesOf(group.issues),
  }))
}

/**
 * Build the unscheduled drawer entries for work items without a valid date range.
 * @param issues - undated work items in display order.
 * @param t - dictionary lookup.
 * @returns drawer items carrying the issue id.
 */
export function issueTimelineUnscheduled(issues: readonly IssueDto[], t: Translate): readonly TimelineUnscheduledItem[] {
  return issues.map(issue => ({
    id: issue.id,
    title: issueDisplayTitle(issue, t),
    label: issue.id,
    icon: (
      <span className={workspaceCss.priorityMark} data-priority={issue.priority ?? "none"} title={t(priorityLabelKey(issue.priority))}>
        <PriorityIcon priority={issue.priority} />
      </span>
    ),
    attrs: { "data-issue-id": issue.id },
  }))
}

/**
 * Build vertical milestone reference markers; when project ids are supplied,
 * only milestones from those projects are kept.
 * @param milestones - project milestones loaded for the visible issues.
 * @param projectIds - optional project filter.
 * @returns dated reference markers.
 */
export function issueMilestoneMarkers(
  milestones: readonly ProjectMilestoneDto[],
  projectIds?: ReadonlySet<string>,
): readonly TimelineReferenceMarker[] {
  return milestones.flatMap((milestone): readonly TimelineReferenceMarker[] => (
    milestone.targetDate === undefined
    || civilDay(milestone.targetDate) === undefined
    || (projectIds !== undefined && !projectIds.has(milestone.projectId))
      ? []
      : [{ id: milestone.id, title: milestone.title, date: milestone.targetDate, state: milestone.state }]
  ))
}
