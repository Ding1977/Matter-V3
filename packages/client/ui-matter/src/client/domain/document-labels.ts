/**
 * Document system tags. Source, tier and lifecycle are derived from document
 * fields and rendered as read-only capsules; they are never stored in
 * `labels_json`, which holds only workspace user labels.
 *
 * @module @matter/ui-matter/client/domain/document-labels
 */

import type { LabelColor } from "@matter/vocab"
import type { Translate } from "../locale.ts"

/** Display and palette color for one derived tag. */
export interface DocumentSystemTagMeta {
  /** Locale label, or the raw tier when no localized name is registered. */
  readonly label: string
  /** Palette key shared with workspace labels. */
  readonly color: LabelColor
}

/** Known 14-layer tier labels and their fixed palette colors. */
export const DOCUMENT_TIER_META: Readonly<Record<string, DocumentSystemTagMeta>> = {
  root: { label: "根规则", color: "slate" },
  agents: { label: "子树规则", color: "slate" },
  architecture: { label: "架构地图", color: "indigo" },
  subsystems: { label: "子系统参考", color: "blue" },
  cookbook: { label: "操作指南", color: "teal" },
  "core-guidelines": { label: "编码规则", color: "purple" },
  "defensive-patterns": { label: "防御模式", color: "red" },
  postmortem: { label: "复盘", color: "orange" },
  "persistence-changes": { label: "持久化", color: "brown" },
  user: { label: "用户指南", color: "pink" },
  i18n: { label: "国际化", color: "cyan" },
  development: { label: "开发指南", color: "green" },
  "package-readme": { label: "包契约", color: "lime" },
  "generated-reference": { label: "生成参考", color: "amber" },
  skills: { label: "Skills", color: "yellow" },
  notes: { label: "决策笔记", color: "indigo" },
}

/** Lifecycle labels and palette colors for repository notes. */
export const DOCUMENT_LIFECYCLE_META: Readonly<Record<string, DocumentSystemTagMeta>> = {
  proposed: { label: "提案中", color: "amber" },
  implemented: { label: "已落地", color: "green" },
  rejected: { label: "已否决", color: "red" },
  archived: { label: "已归档", color: "gray" },
}

/** Source labels rendered by the document UI. */
export const DOCUMENT_SOURCE_META: Readonly<Record<string, DocumentSystemTagMeta>> = {
  matter: { label: "托管", color: "blue" },
  repo: { label: "仓库", color: "slate" },
}

/** Normalize a tier key for map lookups without losing the original fallback. */
function tierLookupKey(tier: string): string {
  const lower = tier.toLowerCase()
  return lower.startsWith("notes/") ? "notes" : lower
}

/** Resolve one tier value to its display metadata. */
export function documentTierMeta(tier: string | undefined): DocumentSystemTagMeta | undefined {
  if (tier === undefined || tier === "") return undefined
  const key = tierLookupKey(tier)
  const direct = DOCUMENT_TIER_META[key]
  if (direct !== undefined) return direct
  return { label: tier, color: "gray" }
}

/** Resolve one lifecycle value to its display metadata. */
export function documentLifecycleMeta(lifecycle: string | undefined): DocumentSystemTagMeta | undefined {
  if (lifecycle === undefined || lifecycle === "") return undefined
  return DOCUMENT_LIFECYCLE_META[lifecycle] ?? { label: lifecycle, color: "gray" }
}

/** Resolve one source value to its display metadata. */
export function documentSourceMeta(source: string): DocumentSystemTagMeta {
  return DOCUMENT_SOURCE_META[source] ?? { label: source, color: "gray" }
}

/** Localized label for a tier value, falling back to its meta label or raw value. */
export function documentTierLabel(tier: string | undefined, t: Translate): string {
  if (tier === undefined || tier === "") return t("docNoTier")
  const key = `docTier_${tierLookupKey(tier)}`
  const translated = t(key)
  if (translated !== key) return translated
  return documentTierMeta(tier)?.label ?? tier
}

/** Localized label for a source value. */
export function documentSourceLabel(source: string, t: Translate): string {
  const key = `docSource_${source}`
  const translated = t(key)
  return translated === key ? documentSourceMeta(source).label : translated
}

/** Localized label for a lifecycle value. */
export function documentLifecycleLabel(lifecycle: string | undefined, t: Translate): string {
  if (lifecycle === undefined || lifecycle === "") return t("docNoLifecycle")
  const key = `docLifecycle_${lifecycle}`
  const translated = t(key)
  return translated === key ? documentLifecycleMeta(lifecycle)?.label ?? lifecycle : translated
}
