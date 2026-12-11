import { describe, expect, it } from 'vitest'
import { checkApprovalPolicy } from './verify-approval-policy.ts'

const valid = {
  requiredApprovals: 2,
  codeowners: ['@alice', '@bob'],
  paths: [{ glob: 'packages/**', requiredApprovals: 2 }],
}

describe('verify-approval-policy', () => {
  it('accepts a valid policy', () => {
    expect(checkApprovalPolicy(valid)).toEqual([])
  })

  it('rejects a non-positive approval count', () => {
    expect(checkApprovalPolicy({ ...valid, requiredApprovals: 0 })[0]).toContain('positive integer')
  })

  it('rejects duplicate codeowners', () => {
    expect(checkApprovalPolicy({ ...valid, codeowners: ['@alice', '@alice'] })[0]).toContain('unique')
  })

  it('rejects an escaping path glob', () => {
    expect(checkApprovalPolicy({ ...valid, paths: [{ glob: '../x', requiredApprovals: 1 }] })[0]).toContain('repository-relative')
  })
})
