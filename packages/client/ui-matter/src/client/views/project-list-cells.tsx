/**
 * Project list cell renderers: dates, member avatars, health, priority,
 * status, progress ring and label chips used by the column table. Pure and
 * presentational; data shaping stays in project-views and ProjectsSection.
 *
 * @module @matter/ui-matter/client/views/project-list-cells
 */

import type { ReactNode } from "react"
import { Box, CalendarDays } from "lucide-react"
import type { LabelColor } from "@matter/vocab"
import type { MemberDto, ProjectDto, ProjectMilestoneDto, ProjectProgressDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { labelColorFor, LABEL_COLOR_HEX } from "../domain/labels.ts"
import { projectProgressPercent } from "../project-views.ts"
import { projectPlanDateLabel } from "../domain/project-date.ts"
import { HealthIcon, PriorityIcon, StatusIcon } from "./icons.tsx"
import vcss from "./project-views.module.css"

/** Avatar palette rotated by member id hash. */
const AVATAR_COLORS: readonly LabelColor[] = ["blue", "purple", "green", "orange", "teal", "rose", "amber", "indigo"]

/** Parse a civil `YYYY-MM-DD` date as UTC. */
function parseCivilDate(value: string | undefined): Date | undefined {
  if (value === undefined) return undefined
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (match === null) return undefined
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))
}

/**
 * Format a civil date compactly for list columns: short month and day, plus
 * year only when it differs from the current year.
 * @param value - civil date `YYYY-MM-DD`.
 * @param locale - BCP 47 locale.
 * @returns the formatted label, or an empty string when invalid.
 */
export function formatCivilDate(value: string | undefined, locale: string): string {
  const date = parseCivilDate(value)
  if (date === undefined) return ""
  const options: Intl.DateTimeFormatOptions = {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
    ...(date.getUTCFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }),
  }
  return new Intl.DateTimeFormat(locale, options).format(date)
}

/**
 * Format a timestamp as a short created label.
 * @param timestamp - epoch milliseconds.
 * @param locale - BCP 47 locale.
 * @returns the formatted label.
 */
export function formatCreatedDate(timestamp: number, locale: string): string {
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return ""
  const options: Intl.DateTimeFormatOptions = {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }),
  }
  return new Intl.DateTimeFormat(locale, options).format(date)
}

/**
 * Resolve a member display name from the workspace directory.
 * @param members - workspace members.
 * @param id - member id.
 * @returns name, email, or the raw id.
 */
export function memberDisplayName(members: readonly MemberDto[], id: string): string {
  const member = members.find(entry => entry.userId === id)
  if (member === undefined) return id
  return member.name !== "" ? member.name : member.email !== "" ? member.email : id
}

/** Deterministic avatar palette color for a member id. */
function avatarColor(id: string): LabelColor {
  let hash = 0
  for (let index = 0; index < id.length; index += 1) hash = (hash * 31 + id.charCodeAt(index)) | 0
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length] ?? "blue"
}

/** One or two display initials: CJK names take the first character, Latin names word initials. */
function initialsOf(name: string): string {
  const trimmed = name.trim()
  if (trimmed === "") return "?"
  if (/[\u3400-\u9fff]/.test(trimmed)) return Array.from(trimmed)[0] ?? "?"
  const words = trimmed.split(/\s+/).filter(Boolean)
  if (words.length > 1) return (words[0]![0]! + words[1]![0]!).toUpperCase()
  return trimmed.slice(0, 2).toUpperCase()
}

/**
 * Small circular member avatar with deterministic color and initials.
 * @param props - member id, display name and optional size.
 * @returns the avatar span.
 */
export function MemberAvatar(props: { readonly id: string; readonly name: string }): ReactNode {
  const { id, name } = props
  return (
    <span
      className={vcss.avatar}
      style={{ background: LABEL_COLOR_HEX[avatarColor(id)] }}
      title={name}
      aria-hidden="true"
    >
      {initialsOf(name)}
    </span>
  )
}

/** Health cell: Linear-style trend icon + localized label, with stale progress badge. */
export function ProjectHealthCell(props: { readonly project: ProjectDto; readonly t: Translate }): ReactNode {
  const { project, t } = props
  const health = project.health
  const stale = project.healthStale === true
    ? <span className={vcss.staleBadge} data-project-health-stale>{t("projectHealthStale")}</span>
    : null
  if (health === undefined) {
    if (stale === null) return <span className={vcss.cellMuted} data-project-health="unreported">—</span>
    return <span className={vcss.healthCell}>{stale}</span>
  }
  return (
    <span className={vcss.healthCell} data-project-health={health} data-health-tone={health} title={t(`health_${health}`)}>
      <span className={vcss.healthIcon} aria-hidden="true">
        <HealthIcon health={health} />
      </span>
      <span className={vcss.healthLabel}>{t(`health_${health}`)}</span>
      {stale}
    </span>
  )
}

/** Priority cell: the shared priority glyph with an accessible label. */
export function ProjectPriorityCell(props: { readonly project: ProjectDto; readonly t: Translate }): ReactNode {
  const { project, t } = props
  const priority = project.priority ?? "none"
  const label = t(`priority_${priority}`)
  return (
    <span className={vcss.priorityCell} data-project-priority={priority} title={label}>
      <PriorityIcon priority={priority === "none" ? undefined : priority} />
      <span className={vcss.srOnly}>{label}</span>
    </span>
  )
}

/** Status cell: Linear-style status icon + localized workflow status. */
export function ProjectStatusCell(props: { readonly project: ProjectDto; readonly t: Translate }): ReactNode {
  const { project, t } = props
  const label = t(`projectStatus_${project.status}`)
  return (
    <span className={vcss.statusCell} data-project-status={project.status} title={label}>
      <span className={vcss.statusIcon} data-status={project.status} aria-hidden="true">
        <StatusIcon status={project.status} />
      </span>
      <span className={vcss.statusLabel}>{label}</span>
    </span>
  )
}

/** Progress cell: Linear-style ring + rounded percentage, or a muted dash when unmeasurable. */
export function ProjectProgressCell(props: {
  readonly progress: ProjectProgressDto | undefined
  readonly status: string
  readonly t: Translate
}): ReactNode {
  const { progress, status, t } = props
  const percent = projectProgressPercent(progress)
  if (percent === null) {
    return <span className={vcss.cellMuted} data-project-progress title={t("projectProgressEmpty")}>—</span>
  }
  const radius = 6
  const circumference = 2 * Math.PI * radius
  const dash = (percent / 100) * circumference
  return (
    <span className={vcss.progressCell} data-project-progress data-status={status} title={`${t("timelineCol_progress")}: ${String(percent)}%`}>
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" className={vcss.progressRing}>
        <circle cx="7" cy="7" r={radius} fill="none" strokeWidth="1.5" className={vcss.progressTrack} />
        <circle
          cx="7"
          cy="7"
          r={radius}
          fill="none"
          strokeWidth="1.5"
          strokeLinecap="round"
          className={vcss.progressFill}
          strokeDasharray={`${dash} ${circumference - dash}`}
          transform="rotate(-90 7 7)"
        />
      </svg>
      <span className={vcss.progressValue}>{percent}%</span>
    </span>
  )
}

/** Lead cell: one member avatar, or a muted dash when unassigned. */
export function ProjectLeadCell(props: {
  readonly project: ProjectDto
  readonly members: readonly MemberDto[]
  readonly t: Translate
}): ReactNode {
  const { project, members, t } = props
  if (project.leadId === undefined || project.leadId === "") return <span className={vcss.cellMuted}>—</span>
  const name = memberDisplayName(members, project.leadId)
  return (
    <span className={vcss.leadCell} data-project-lead={project.leadId} title={name}>
      <MemberAvatar id={project.leadId} name={name} />
      <span className={vcss.srOnly}>{`${t("projectLead")} ${name}`}</span>
    </span>
  )
}

/** Members cell: stacked avatars for roster members other than the lead. */
export function ProjectMembersCell(props: {
  readonly project: ProjectDto
  readonly members: readonly MemberDto[]
  readonly t: Translate
}): ReactNode {
  const { project, members, t } = props
  const roster = (project.memberIds ?? []).filter(id => id !== project.leadId)
  if (roster.length === 0) return <span className={vcss.cellMuted}>—</span>
  const visible = roster.slice(0, 2)
  const overflow = roster.length - visible.length
  const names = roster.map(id => memberDisplayName(members, id)).join(", ")
  return (
    <span className={vcss.membersCell} data-project-members title={names}>
      {visible.map(id => {
        const name = memberDisplayName(members, id)
        return <MemberAvatar key={id} id={id} name={name} />
      })}
      {overflow > 0 ? <span className={vcss.memberOverflow}>{`+${String(overflow)}`}</span> : null}
      <span className={vcss.srOnly}>{`${t("projectMembers")} ${names}`}</span>
    </span>
  )
}

/** Date cell for start, target and created columns. */
export function ProjectDateCell(props: {
  readonly kind: "start" | "target" | "created"
  readonly project: ProjectDto
  readonly locale: string
  readonly t: Translate
}): ReactNode {
  const { kind, project, locale, t } = props
  if (kind === "created") {
    const created = formatCreatedDate(project.createdAt, locale)
    return (
      <span className={vcss.dateCell} data-project-created>
        <span className={vcss.dateText}>{created}</span>
      </span>
    )
  }
  const value = kind === "start" ? project.startDate : project.targetDate
  const resolution = kind === "start" ? project.startResolution : project.targetResolution
  const formatted = resolution !== undefined && resolution !== "day"
    ? projectPlanDateLabel(value, resolution, locale)
    : formatCivilDate(value, locale)
  if (formatted === "") return <span className={vcss.cellMuted} data-project-date-empty={kind}>—</span>
  const targetDate = parseCivilDate(project.targetDate)
  const today = new Date()
  const todayUtc = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())
  const overdue = kind === "target"
    && targetDate !== undefined
    && targetDate.getTime() < todayUtc
    && project.status !== "completed"
    && project.status !== "canceled"
    && project.archivedAt === undefined
  return (
    <span
      className={vcss.dateCell}
      data-project-start={kind === "start" ? value : undefined}
      data-project-target={kind === "target" ? value : undefined}
      data-overdue={overdue ? "true" : undefined}
      title={kind === "start" ? t("projectStart") : t("projectEnd")}
    >
      <CalendarDays size={14} strokeWidth={1.5} aria-hidden="true" className={vcss.dateIcon} />
      <span className={vcss.dateText}>{formatted}</span>
    </span>
  )
}

/** Project key cell: muted monospace key on one line with ellipsis. */
export function ProjectKeyCell(props: { readonly project: ProjectDto }): ReactNode {
  const { project } = props
  return (
    <span className={vcss.projectKeyCell} data-project-key title={project.key}>
      {project.key}
    </span>
  )
}

/** Milestone cell: focus milestone diamond, title and target date on one line. */
export function ProjectMilestoneCell(props: {
  readonly milestone: ProjectMilestoneDto | undefined
  readonly locale: string
}): ReactNode {
  const { milestone, locale } = props
  if (milestone === undefined) return <span className={vcss.cellMuted} data-project-milestone-empty>—</span>
  const date = formatCivilDate(milestone.targetDate, locale)
  const label = date === "" ? milestone.title : `${milestone.title} · ${date}`
  return (
    <span className={vcss.milestoneCell} data-project-milestone={milestone.id} title={label}>
      <span className={vcss.milestoneDiamond} data-milestone-state={milestone.state} aria-hidden="true" />
      <span className={vcss.milestoneTitle}>{milestone.title}</span>
      {date === "" ? null : <span className={vcss.milestoneDate}>{date}</span>}
    </span>
  )
}

/** Summary cell: single-line truncated description with full tooltip text. */
export function ProjectSummaryCell(props: { readonly project: ProjectDto }): ReactNode {
  const { project } = props
  if (project.summary === undefined || project.summary === "") {
    return <span className={vcss.cellMuted} data-project-summary-empty>—</span>
  }
  return (
    <span className={vcss.summaryCell} data-project-summary title={project.summary}>
      {project.summary}
    </span>
  )
}

/** Labels cell: up to two colored label chips plus an overflow count. */
export function ProjectLabelsCell(props: { readonly project: ProjectDto }): ReactNode {
  const { project } = props
  const labels = project.labels ?? []
  if (labels.length === 0) return <span className={vcss.cellMuted}>—</span>
  const visible = labels.slice(0, 2)
  const overflow = labels.length - visible.length
  return (
    <span className={vcss.labelsCell} data-project-labels title={labels.join(", ")}>
      {visible.map(label => (
        <span key={label} className={vcss.labelChip}>
          <span
            className={vcss.labelDot}
            style={{ background: LABEL_COLOR_HEX[labelColorFor(label, [])] }}
            aria-hidden="true"
          />
          <span className={vcss.labelText}>{label}</span>
        </span>
      ))}
      {overflow > 0 ? <span className={vcss.labelMore}>{`+${String(overflow)}`}</span> : null}
    </span>
  )
}

/** Placeholder glyph for projects without an icon or color. */
export function ProjectDefaultGlyph(): ReactNode {
  return <Box size={15} strokeWidth={1.5} aria-hidden="true" className={vcss.projectDefaultGlyph} />
}
