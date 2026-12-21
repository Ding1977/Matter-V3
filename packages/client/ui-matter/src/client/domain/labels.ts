/**
 * Label color system and system tag definitions. System tags are grouped into
 * issue types, areas and collaboration labels; custom labels live in the
 * workspace catalog. Colors are system palette keys, never free-form hex.
 *
 * @module @matter/ui-matter/client/domain/labels
 */

import { ISSUE_TYPES, LABEL_COLORS, type IssueType, type LabelColor } from "@matter/vocab"
import type { LabelDto } from "../contract/index.ts"

/** Hex values for the shared system label palette (dot/chip color only). */
export const LABEL_COLOR_HEX: Readonly<Record<LabelColor, string>> = {
  gray: "#8a8f98",
  red: "#e5534b",
  orange: "#e08a3c",
  amber: "#d99a2b",
  yellow: "#c4a419",
  lime: "#8fb43a",
  green: "#3fa27a",
  teal: "#2a9d8f",
  cyan: "#3ba7c2",
  blue: "#5b8def",
  indigo: "#5a6fe0",
  purple: "#8b6ce6",
  pink: "#d66ba0",
  rose: "#e0668a",
  brown: "#a1785a",
  slate: "#708090",
}

/** Locale keys for system color display names. */
export const LABEL_COLOR_NAME_KEYS: Readonly<Record<LabelColor, string>> = {
  gray: "labelColor_gray",
  red: "labelColor_red",
  orange: "labelColor_orange",
  amber: "labelColor_amber",
  yellow: "labelColor_yellow",
  lime: "labelColor_lime",
  green: "labelColor_green",
  teal: "labelColor_teal",
  cyan: "labelColor_cyan",
  blue: "labelColor_blue",
  indigo: "labelColor_indigo",
  purple: "labelColor_purple",
  pink: "labelColor_pink",
  rose: "labelColor_rose",
  brown: "labelColor_brown",
  slate: "labelColor_slate",
}

/** One system tag definition with its stable stored value and palette color. */
export interface SystemTagDefinition {
  readonly name: string
  readonly color: LabelColor
}

/** System colors for issue types. */
export const SYSTEM_TYPE_COLORS: Readonly<Record<IssueType, LabelColor>> = {
  feature: "blue",
  bug: "red",
  task: "gray",
}

/** System area tags (values match existing work-item area strings). */
export const SYSTEM_AREA_TAGS: readonly SystemTagDefinition[] = [
  { name: "architecture", color: "indigo" },
  { name: "ui", color: "purple" },
  { name: "pm", color: "green" },
  { name: "backend", color: "blue" },
  { name: "frontend", color: "cyan" },
  { name: "data", color: "teal" },
  { name: "docs", color: "amber" },
  { name: "infra", color: "slate" },
]

/** System collaboration labels (values stored in issue.labels). */
export const SYSTEM_COLLAB_TAGS: readonly SystemTagDefinition[] = [
  { name: "阻塞", color: "red" },
  { name: "需要设计", color: "purple" },
  { name: "需要评审", color: "amber" },
  { name: "快速修复", color: "green" },
  { name: "技术债", color: "gray" },
  { name: "探索", color: "blue" },
]

/** Resolve a palette key to its hex value; unknown keys fall back to gray. */
export function labelColorHex(color: string): string {
  return LABEL_COLOR_HEX[color as LabelColor] ?? LABEL_COLOR_HEX.gray
}

/** Normalize a string to a palette key. */
export function labelColorKey(color: string): LabelColor {
  return (LABEL_COLORS as readonly string[]).includes(color) ? color as LabelColor : "gray"
}

/** Stable hash palette color used for unregistered legacy values. */
function hashColor(name: string): LabelColor {
  let hash = 0
  for (let index = 0; index < name.length; index += 1) hash = (hash * 31 + name.charCodeAt(index)) | 0
  return LABEL_COLORS[Math.abs(hash) % LABEL_COLORS.length] ?? "gray"
}

/** Palette color for an issue type value. */
export function typeColor(type: string): LabelColor {
  return SYSTEM_TYPE_COLORS[type as IssueType] ?? hashColor(type)
}

/** Palette color for an area value; known system areas keep their color. */
export function areaColor(area: string): LabelColor {
  return SYSTEM_AREA_TAGS.find(tag => tag.name === area)?.color ?? hashColor(area)
}

/** Palette color for a system collaboration label, when it is registered. */
export function systemCollabColor(name: string): LabelColor | undefined {
  return SYSTEM_COLLAB_TAGS.find(tag => tag.name === name)?.color
}

/** Palette color for one label name, resolving custom (including archived) definitions. */
export function labelColorFor(name: string, customLabels: readonly LabelDto[]): LabelColor {
  const system = systemCollabColor(name)
  if (system !== undefined) return system
  const custom = customLabels.find(label => label.name === name)
  if (custom !== undefined) return labelColorKey(custom.color)
  return hashColor(name)
}

/** Active custom labels offered in pickers. */
export function activeCustomLabels(labels: readonly LabelDto[]): readonly LabelDto[] {
  return labels.filter(label => !label.archived)
}

/** True when an issue type is one of the built-in type tags. */
export function isIssueType(value: string): value is IssueType {
  return (ISSUE_TYPES as readonly string[]).includes(value)
}
