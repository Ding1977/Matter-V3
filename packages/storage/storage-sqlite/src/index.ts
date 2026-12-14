/**
 * Matter's SQLite provider: the only package in the workspace that contains SQL.
 *
 * @module @matter/storage-sqlite
 */

export { openMatterDb, type MatterDbOptions } from "./db.ts"
export {
  MATTER_APPLICATION_ID,
  MATTER_SCHEMA_VERSION,
  MIGRATIONS,
  type Migration,
} from "./schema.ts"
