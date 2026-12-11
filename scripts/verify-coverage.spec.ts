import { describe, expect, it } from 'vitest'
import { checkCoverage } from './verify-coverage.ts'

const complete = {
  '/p/src/a.ts': {
    lines: { pct: 100 },
    functions: { pct: 100 },
    branches: { pct: 100 },
    statements: { pct: 100 },
  },
}

describe('verify-coverage', () => {
  it('accepts full coverage', () => {
    expect(checkCoverage(complete)).toEqual([])
  })

  it('rejects a partially covered file', () => {
    const partial = { ...complete, '/p/src/a.ts': { ...complete['/p/src/a.ts'], lines: { pct: 99 } } }
    expect(checkCoverage(partial)[0]).toContain('lines 99%')
  })

  it('rejects an empty summary', () => {
    expect(checkCoverage({ total: complete['/p/src/a.ts'] })).toEqual(['coverage summary has no source files'])
  })
})
