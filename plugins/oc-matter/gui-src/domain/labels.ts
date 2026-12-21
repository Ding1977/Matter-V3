/**
 * Vocabulary labels, icon names and avatar colors for Matter views.
 *
 * The values map onto the shared Matter vocabulary; the keys resolve through
 * the plugin's own locale catalogs, and the icons are the plugin's own
 * `gui/icons/*.svg` glyphs unless a host icon name is documented here.
 *
 * @module @matter/oc-matter/gui-src/domain/labels
 */

import { ISSUE_PRIORITIES, ISSUE_STATUSES, ISSUE_TYPES } from "../types"

/** Semantic color tokens the views use for status and priority glyphs. */
export type StatusColor = "status-success" | "status-warning" | "status-danger" | "status-info" | "icon-weaker"

/** `avatar-*` fills for letter tiles. */
export type AvatarToken =
  | "avatar-orange"
  | "avatar-yellow"
  | "avatar-cyan"
  | "avatar-green"
  | "avatar-red"
  | "avatar-pink"
  | "avatar-blue"
  | "avatar-purple"

const AVATAR_TOKENS: readonly AvatarToken[] = [
  "avatar-orange",
  "avatar-yellow",
  "avatar-cyan",
  "avatar-green",
  "avatar-red",
  "avatar-pink",
  "avatar-blue",
  "avatar-purple",
]

/** Locale key for one issue status, or undefined for an unknown status. */
export function statusLabelKey(status: string): string | undefined {
  return ISSUE_STATUSES.includes(status as (typeof ISSUE_STATUSES)[number]) ? `status.${status}` : undefined
}

/** Locale key for one priority. */
export function priorityLabelKey(priority: string | undefined): string {
  const value = priority ?? "none"
  return ISSUE_PRIORITIES.includes(value as (typeof ISSUE_PRIORITIES)[number]) ? `priority.${value}` : `priority.${value}`
}

/** Locale key for one issue type. */
export function typeLabelKey(type: string): string | undefined {
  return ISSUE_TYPES.includes(type as (typeof ISSUE_TYPES)[number]) ? `type.${type}` : undefined
}

/** Locale key for one document link role. */
export function roleLabelKey(role: string): string {
  return `role.${role}`
}

/** Localized label fallback for unknown vocabulary values. */
export function labelKeyFor(kind: "status" | "priority" | "type" | "role", value: string): string {
  if (kind === "status") return statusLabelKey(value) ?? value
  if (kind === "priority") return priorityLabelKey(value)
  if (kind === "type") return typeLabelKey(value) ?? value
  return roleLabelKey(value)
}

/** Status glyph name in `gui/icons`. */
export function statusIconName(status: string): string {
  return statusLabelKey(status) === undefined ? "matter-status-todo" : `matter-status-${status}`
}

/** Status glyph color token. */
export function statusColor(status: string): StatusColor {
  switch (status) {
    case "done":
      return "status-success"
    case "in_progress":
    case "in_review":
      return "status-info"
    case "todo":
      return "icon-weaker"
    case "canceled":
    case "duplicate":
      return "icon-weaker"
    case "backlog":
    default:
      return "status-warning"
  }
}

/** Priority glyph name in `gui/icons`. */
export function priorityIconName(priority: string | undefined): string {
  const value = priority ?? "none"
  return `matter-priority-${ISSUE_PRIORITIES.includes(value as (typeof ISSUE_PRIORITIES)[number]) ? value : "none"}`
}

/** Priority glyph color token. */
export function priorityColor(priority: string | undefined): StatusColor {
  switch (priority) {
    case "p0":
      return "status-danger"
    case "p1":
      return "status-warning"
    case "p2":
      return "status-info"
    case "p3":
    case "none":
    default:
      return "icon-weaker"
  }
}

/** Type glyph name in `gui/icons`. */
export function typeIconName(type: string): string {
  return `matter-type-${ISSUE_TYPES.includes(type as (typeof ISSUE_TYPES)[number]) ? type : "task"}`
}

/** Stable avatar token for a member id or display name. */
export function avatarTokenFor(name: string): AvatarToken {
  if (name === "") return "avatar-blue"
  let hash = 0
  for (const character of name) hash = (hash * 31 + (character.codePointAt(0) ?? 0)) >>> 0
  return AVATAR_TOKENS[hash % AVATAR_TOKENS.length] ?? "avatar-blue"
}

/** First letter of a member id for an avatar tile. */
export function avatarLetter(name: string): string {
  const trimmed = name.trim()
  if (trimmed === "") return "?"
  const codePoint = [...trimmed][0]
  return (codePoint ?? "?").toUpperCase()
}

/** Compact display id for a member id known only as an opaque string. */
export function memberDisplay(memberId: string): string {
  return memberId.trim() === "" ? "?" : memberId
}

/** Format a ms timestamp as a short civil date without locale imports. */
export function dateInputValue(value: string | undefined): string {
  return value ?? ""
}
