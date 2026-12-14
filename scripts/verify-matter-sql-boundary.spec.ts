import { describe, expect, it } from 'vitest'
import { checkSqlBoundary } from './verify-matter-sql-boundary.ts'

describe('verify-matter-sql-boundary', () => {
  it('allows SQL inside the storage provider', () => {
    expect(checkSqlBoundary('packages/storage/storage-sqlite/src/schema.ts', 'const V1 = `CREATE TABLE t (id TEXT)`'))
      .toEqual([])
  })

  it('rejects SQL in a domain package', () => {
    const errors = checkSqlBoundary('packages/pm/issue/src/index.ts', 'const q = "SELECT id FROM issue WHERE x = 1"')
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('contains SQL outside')
  })

  it('rejects a second driver handle in a domain package', () => {
    const errors = checkSqlBoundary('packages/pm/issue/src/index.ts', 'import { DatabaseSync } from "node:sqlite"')
    expect(errors.join('\n')).toContain('uses the SQLite driver outside')
  })

  it('ignores prose that mentions SQL without a statement', () => {
    expect(checkSqlBoundary('packages/pm/issue/src/index.ts', '/** No SQL lives here; the provider owns it. */'))
      .toEqual([])
  })

  it('does not treat UI copy as SQL', () => {
    expect(checkSqlBoundary('packages/client/ui-matter/src/client/locale.ts', 'selectAll: "Select all",')).toEqual([])
  })
})
