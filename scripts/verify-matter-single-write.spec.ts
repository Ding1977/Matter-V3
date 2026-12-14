import { describe, expect, it } from 'vitest'
import { checkSingleWrite } from './verify-matter-single-write.ts'

describe('verify-matter-single-write', () => {
  it('allows the provider to open the driver', () => {
    expect(checkSingleWrite('packages/storage/storage-sqlite/src/db.ts', 'import { DatabaseSync } from "node:sqlite"'))
      .toEqual([])
  })

  it('rejects a second driver open in a domain package', () => {
    const errors = checkSingleWrite('packages/pm/issue/src/index.ts', 'import { DatabaseSync } from "node:sqlite"')
    expect(errors.join('\n')).toContain('opens node:sqlite outside')
  })

  it('allows a controller to mount the provider', () => {
    expect(checkSingleWrite('packages/api/issue-controller/tests/service.spec.ts', 'import { openMatterDb } from "@matter/storage-sqlite"'))
      .toEqual([])
  })

  it('rejects a domain package mounting the provider', () => {
    const errors = checkSingleWrite('packages/pm/issue/src/index.ts', 'import { openMatterDb } from "@matter/storage-sqlite"')
    expect(errors.join('\n')).toContain('mounts @matter/storage-sqlite outside')
  })
})
