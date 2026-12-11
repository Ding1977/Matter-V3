import { describe, expect, it } from 'vitest'
import { checkLazySearch } from './verify-cli-lazy-search-startup-smoke.ts'

const help = { status: 0, marker: false, ms: 40 }
const search = { status: 0, marker: true, ms: 60 }

describe('verify-cli-lazy-search-startup-smoke', () => {
  it('accepts a lazy help path and a working search path', () => {
    expect(checkLazySearch(help, search)).toEqual([])
  })

  it('rejects help importing the search module', () => {
    expect(checkLazySearch({ ...help, marker: true }, search)[0]).toContain('startup path is no longer lazy')
  })

  it('rejects a broken lazy import on search', () => {
    expect(checkLazySearch(help, { ...search, marker: false })[0]).toContain('lazy path is broken')
  })

  it('rejects a failing invocation', () => {
    expect(checkLazySearch({ ...help, status: 1 }, search)[0]).toContain('help exited with 1')
    expect(checkLazySearch(help, { ...search, status: 2 })[0]).toContain('search exited with 2')
  })

  it('enforces the startup budget', () => {
    expect(checkLazySearch({ ...help, ms: 200 }, search, 100)[0]).toContain('200ms > 100ms budget')
  })
})
