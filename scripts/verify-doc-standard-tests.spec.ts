import { describe, expect, it } from 'vitest'
import { parseTestSummary } from './lib/vitest.ts'
import type { Gate } from './run-gates.ts'
import { docStandardSpecs, specPathFor } from './verify-doc-standard-tests.ts'

function gate(id: string, script: string): Gate {
  return { id, label: id, command: [process.execPath, '--import', 'tsx', script] }
}

describe('verify-doc-standard-tests', () => {
  it('derives a spec path from the gate command', () => {
    expect(specPathFor(gate('markdown-wrap', 'scripts/verify-md-wrap.ts'))).toBe('scripts/verify-md-wrap.spec.ts')
  })

  it('ignores gates without a script command', () => {
    expect(specPathFor({ id: 'typecheck', label: 'typecheck', command: ['tsc', '--noEmit'] })).toBeNull()
  })

  it('selects only doc-standard rule specs', () => {
    const specs = docStandardSpecs([
      gate('markdown-wrap', 'scripts/verify-md-wrap.ts'),
      gate('markdown-links', 'scripts/verify-md-links.ts'),
      gate('duplication', 'scripts/verify-duplication.ts'),
    ])
    expect(specs).toEqual(['scripts/verify-md-links.spec.ts', 'scripts/verify-md-wrap.spec.ts'])
  })

  it('parses a passing vitest summary', () => {
    expect(parseTestSummary(' Test Files  2 passed (2)\n      Tests  9 passed (9)')).toEqual({ files: 2, tests: 9 })
  })

  it('ignores ANSI colors when parsing', () => {
    expect(parseTestSummary('\u001b[32mTests  3 passed (3)\u001b[0m')).toEqual({ files: 0, tests: 3 })
  })

  it('rejects output without a test summary', () => {
    expect(parseTestSummary('No test files found')).toBeNull()
  })
})
