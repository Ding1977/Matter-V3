import { describe, expect, it } from 'vitest'
import { checkRelease } from './verify-persistence-releases.ts'

const body = '# 0.1.0\n\n## Changes\n\nX.\n\n## Compatibility\n\nY.\n'
const data = { version: '0.1.0', format: '0.1.0' }

describe('verify-persistence-releases', () => {
  it('accepts a valid release record', () => {
    expect(checkRelease('v0.1.0.md', data, body, () => true)).toEqual([])
  })

  it('rejects a missing format schema', () => {
    expect(checkRelease('v0.1.0.md', data, body, () => false)[0]).toContain('has no schema')
  })

  it('rejects missing sections', () => {
    expect(checkRelease('v0.1.0.md', data, '# 0.1.0\n', () => true).some(error => error.includes('missing "## Changes"'))).toBe(true)
  })

  it('rejects a non-semver version', () => {
    expect(checkRelease('v0.1.0.md', { version: 'latest', format: '0.1.0' }, body, () => true)[0]).toContain('version must be semver')
  })
})
