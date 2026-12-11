import { describe, expect, it } from 'vitest'
import { lintProblemCount, resolveLinter } from './verify-lint.ts'

describe('verify-lint', () => {
  it('prefers oxlint over eslint', () => {
    expect(resolveLinter(name => name === 'eslint' || name === 'oxlint')).toBe('oxlint')
  })

  it('falls back to eslint', () => {
    expect(resolveLinter(name => name === 'eslint')).toBe('eslint')
  })

  it('returns null when no linter is installed', () => {
    expect(resolveLinter(() => false)).toBeNull()
  })

  it('counts oxlint finding lines', () => {
    const output = [
      'scripts/a.ts:1:2: warning eslint(no-debugger): nope help: remove it',
      'scripts/b.ts:3:4: error eslint(no-unused-vars): nope help: remove it',
    ].join('\n')
    expect(lintProblemCount(output)).toBe(2)
  })

  it('parses summary-style problem counts', () => {
    expect(lintProblemCount('✖ 3 problems (2 errors, 1 warning)')).toBe(3)
  })

  it('parses eslint problem counts', () => {
    expect(lintProblemCount('✖ 2 problems (2 errors, 0 warnings)')).toBe(2)
  })

  it('ignores ANSI colors', () => {
    expect(lintProblemCount('\u001b[31m✖ 1 problem (1 error, 0 warnings)\u001b[0m')).toBe(1)
  })

  it('returns zero when no summary is present', () => {
    expect(lintProblemCount('something else')).toBe(0)
  })
})
