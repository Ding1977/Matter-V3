/**
 * Data-driven catalogs for the document relation picker. Target kinds and
 * relation types are plain option lists, so new kinds or types are added by
 * extending these arrays (and the backend relation store accepts any type).
 *
 * @module @matter/ui-matter/client/domain/document-relations
 */

/** One selectable relation target kind. */
export interface RelationTargetKindOption {
  readonly id: "document" | "issue" | "project"
  readonly labelKey: string
  /** Read-only kinds are shown when present but cannot be created from the picker. */
  readonly readOnly?: boolean
}

/** Level-one target kinds; extend this list to add fields/domains. */
export const DOCUMENT_RELATION_TARGET_KINDS: readonly RelationTargetKindOption[] = [
  { id: "document", labelKey: "docRelateKindDocument" },
  { id: "issue", labelKey: "docRelateKindIssue" },
  { id: "project", labelKey: "docRelateKindProject", readOnly: true },
]

/** One relation type option. */
export interface RelationTypeOption {
  readonly id: string
  readonly labelKey: string
}

/** Built-in relation types; the picker also accepts a custom type. */
export const DOCUMENT_RELATION_TYPE_OPTIONS: readonly RelationTypeOption[] = [
  { id: "related", labelKey: "docRelateType_related" },
  { id: "references", labelKey: "docRelateType_references" },
  { id: "depends_on", labelKey: "docRelateType_depends_on" },
]

/**
 * Effective updated instant for display and sorting: a repository document's
 * disk modification time when known, otherwise the stored write instant.
 * @param doc - document carrying the stored and repository timestamps.
 * @returns epoch milliseconds.
 */
export function documentUpdatedAt(doc: { readonly updatedAt: number; readonly repoModifiedAt?: number }): number {
  return doc.repoModifiedAt ?? doc.updatedAt
}

/**
 * Format a document timestamp in local time as YYYY-MM-DD HH:mm, optionally
 * with seconds for precise repository modification times.
 * @param at - epoch milliseconds.
 * @param options - `seconds` appends `:ss`.
 * @returns the formatted local timestamp, or an em dash for invalid input.
 */
export function formatDocumentTime(at: number, options: { readonly seconds?: boolean } = {}): string {
  if (!Number.isFinite(at)) return "—"
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return "—"
  const pad = (value: number): string => String(value).padStart(2, "0")
  const base = `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
  return options.seconds === true ? `${base}:${pad(date.getSeconds())}` : base
}
