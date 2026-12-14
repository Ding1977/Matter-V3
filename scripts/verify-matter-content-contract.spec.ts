import { describe, expect, it } from 'vitest'
import { checkContentContract } from './verify-matter-content-contract.ts'

describe('verify-matter-content-contract', () => {
  it('allows Markdown on a detail shape', () => {
    expect(checkContentContract('packages/api/issue-controller/src/dto.ts', `
      export interface IssueDto { readonly id: string; readonly md?: string }
    `)).toEqual([])
  })

  it('rejects blocks on a detail shape', () => {
    const errors = checkContentContract('packages/api/issue-controller/src/dto.ts', `
      export interface IssueDto { readonly id: string; readonly blocks?: readonly unknown[] }
    `)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('exposes block structure')
  })

  it('rejects blocksJson on a list shape but allows it on the editor shape', () => {
    const bad = checkContentContract('packages/api/document-controller/src/dto.ts', `
      export interface DocumentDto { readonly blocksJson: string }
    `)
    expect(bad).toHaveLength(1)

    const good = checkContentContract('packages/api/document-controller/src/dto.ts', `
      export interface DocumentEditorDto { readonly blocksJson: string }
    `)
    expect(good).toEqual([])
  })
})
