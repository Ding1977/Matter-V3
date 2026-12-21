/**
 * Workspace-defined work-item custom property repository over Matter's SQLite
 * schema. Definitions live in `issue_property`; per-issue values live in
 * `issue_property_value` as JSON scalars or option-label arrays.
 *
 * @module @matter/storage-sqlite/issue-properties
 */

import type { StatementSync } from "node:sqlite"
import type {
  IssuePropertyRecord,
  IssuePropertyStore,
  IssuePropertyValue,
} from "@matter/storage"

/** Access to the statement cache owned by the connection. */
type Prepare = (sql: string) => StatementSync

const INSERT = `
INSERT INTO issue_property (id, workspace_id, name, type, options_json, position, created_at)
VALUES (?, ?, ?, ?, ?, ?, ?)
`
const LIST = `
SELECT id, workspace_id, name, type, options_json, position, created_at
FROM issue_property WHERE workspace_id = ? ORDER BY position ASC, id ASC
`
const GET = `
SELECT id, workspace_id, name, type, options_json, position, created_at
FROM issue_property WHERE id = ?
`
const FIND_BY_NAME = `
SELECT id, workspace_id, name, type, options_json, position, created_at
FROM issue_property WHERE workspace_id = ? AND name = ?
`
const UPDATE_DEFINITION = "UPDATE issue_property SET type = ?, options_json = ? WHERE workspace_id = ? AND id = ?"
const REMOVE_VALUES = "DELETE FROM issue_property_value WHERE property_id = ?"
const REMOVE = "DELETE FROM issue_property WHERE workspace_id = ? AND id = ?"
const VALUES = "SELECT property_id, value_json FROM issue_property_value WHERE issue_id = ? ORDER BY property_id ASC"
const UPSERT_VALUE = `
INSERT INTO issue_property_value (issue_id, property_id, value_json, updated_at) VALUES (?, ?, ?, ?)
ON CONFLICT (issue_id, property_id) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
`
const DELETE_VALUE = "DELETE FROM issue_property_value WHERE issue_id = ? AND property_id = ?"

/** Read one column as text. */
function str(row: Record<string, unknown>, column: string): string {
  const value = row[column]
  if (typeof value !== "string") throw new Error(`issue_properties: expected text ${column}`)
  return value
}

/** Read one column as a number. */
function num(row: Record<string, unknown>, column: string): number {
  const value = row[column]
  if (typeof value !== "number") throw new Error(`issue_properties: expected number ${column}`)
  return value
}

/** Parse the stored option-label array. */
function parseOptions(raw: string): string[] {
  const parsed: unknown = JSON.parse(raw)
  return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === "string") : []
}

/** Parse one stored custom value. */
function parseValue(raw: string): IssuePropertyValue {
  const parsed: unknown = JSON.parse(raw)
  if (typeof parsed === "string" || typeof parsed === "number" || typeof parsed === "boolean") return parsed
  if (Array.isArray(parsed)) return parsed.filter((entry): entry is string => typeof entry === "string")
  return ""
}

/** Map one property row. */
function propertyRow(row: Record<string, unknown>): IssuePropertyRecord {
  return {
    id: str(row, "id"),
    workspaceId: str(row, "workspace_id"),
    name: str(row, "name"),
    type: str(row, "type"),
    options: parseOptions(str(row, "options_json")),
    position: num(row, "position"),
    createdAt: num(row, "created_at"),
  }
}

/**
 * Build the custom-property repository.
 * @param prepare - statement cache accessor.
 * @returns the repository.
 */
export function createIssuePropertyStore(prepare: Prepare): IssuePropertyStore {
  return {
    list: (workspaceId) => prepare(LIST).all(workspaceId).map(row => propertyRow(row as Record<string, unknown>)),
    get: (id) => {
      const row = prepare(GET).get(id)
      return row === undefined ? undefined : propertyRow(row as Record<string, unknown>)
    },
    findByName: (workspaceId, name) => {
      const row = prepare(FIND_BY_NAME).get(workspaceId, name)
      return row === undefined ? undefined : propertyRow(row as Record<string, unknown>)
    },
    insert: (record) => {
      prepare(INSERT).run(
        record.id,
        record.workspaceId,
        record.name,
        record.type,
        JSON.stringify(record.options),
        record.position,
        record.createdAt,
      )
    },
    update: (workspaceId, id, type, options) =>
      Number(prepare(UPDATE_DEFINITION).run(type, JSON.stringify(options), workspaceId, id).changes) > 0,
    clearValues: (propertyId) => {
      prepare(REMOVE_VALUES).run(propertyId)
    },
    remove: (workspaceId, id) => {
      const current = prepare(GET).get(id) as Record<string, unknown> | undefined
      if (current === undefined || str(current, "workspace_id") !== workspaceId) return false
      prepare(REMOVE_VALUES).run(id)
      return Number(prepare(REMOVE).run(workspaceId, id).changes) > 0
    },
    values: (issueId) => {
      const out: Record<string, IssuePropertyValue> = {}
      for (const row of prepare(VALUES).all(issueId)) {
        const record = row as Record<string, unknown>
        out[str(record, "property_id")] = parseValue(str(record, "value_json"))
      }
      return out
    },
    setValues: (issueId, patch, updatedAt) => {
      for (const [propertyId, value] of Object.entries(patch)) {
        if (value === null) {
          prepare(DELETE_VALUE).run(issueId, propertyId)
          continue
        }
        prepare(UPSERT_VALUE).run(issueId, propertyId, JSON.stringify(value), updatedAt)
      }
    },
  }
}
