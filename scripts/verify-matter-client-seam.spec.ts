import { describe, expect, it } from 'vitest'
import { checkClientHostBoundary, checkUiMatterDataSeam } from './verify-matter-client-seam.ts'

describe('verify-matter-client-seam', () => {
  it('allows a page that reads through the shared data service', () => {
    const file = 'packages/client/ui-matter/src/client/source.ts'
    const text = [
      'import type { MatterClient } from "@matter/client-data/client"',
      'export function read(ctx: { get(name: string): unknown }) {',
      '  return ctx.get("matterData")',
      '}',
    ].join('\n')
    expect(checkUiMatterDataSeam(file, text)).toEqual([])
  })

  it('rejects direct Remote, fetch and generated Remote imports in ui-matter', () => {
    const file = 'packages/client/ui-matter/src/client/source.ts'
    const text = [
      'import REMOTE from "@matter/issue-controller/remote"',
      'const remote = ctx.remote',
      'await remote.$mount(REMOTE)',
      'const data = await fetch("/api")',
    ].join('\n')
    const violations = checkUiMatterDataSeam(file, text)
    expect(violations).toHaveLength(4)
    expect(violations.join('\n')).toMatch(/ctx\.remote/)
    expect(violations.join('\n')).toMatch(/generated Remote/)
    expect(violations.join('\n')).toMatch(/fetch directly/)
  })

  it('ignores the same words inside comments', () => {
    const file = 'packages/client/ui-matter/src/client/source.ts'
    expect(checkUiMatterDataSeam(file, '// old code used ctx.remote and fetch("/api")')).toEqual([])
  })

  it('rejects Node and storage modules in any client package', () => {
    const file = 'packages/client/example/src/client/index.ts'
    const violations = checkClientHostBoundary(file, [
      'import { readFileSync } from "node:fs"',
      'import { openDb } from "@matter/storage-sqlite"',
      'import type { IssueDto } from "@matter/issue-controller/types"',
      'import { ISSUE_STATUSES } from "@matter/vocab"',
    ].join('\n'))
    expect(violations).toHaveLength(2)
    expect(violations.join('\n')).toMatch(/node:fs/)
    expect(violations.join('\n')).toMatch(/storage-sqlite/)
  })

  it('allows browser-safe DTO types and vocabulary', () => {
    const file = 'packages/client/example/src/client/index.ts'
    expect(checkClientHostBoundary(file, [
      'import type { IssueDto } from "@matter/issue-controller/types"',
      'import { ISSUE_STATUSES } from "@matter/vocab"',
      'import REMOTE from "@matter/issue-controller/remote"',
    ].join('\n'))).toEqual([])
  })
})
