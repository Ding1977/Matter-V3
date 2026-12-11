import { describe, expect, it } from 'vitest'
import { checkSelectors } from './verify-css-selectors.ts'

describe('verify-css-selectors', () => {
  it('accepts scoped selectors', () => {
    expect(checkSelectors('.demo-view { color: red; }\n#root { color: red; }\n[data-x] { color: red; }\n')).toEqual([])
  })

  it('rejects a bare element selector', () => {
    expect(checkSelectors('button { color: red; }\n')[0]).toContain('must be scoped')
  })

  it('rejects a universal selector', () => {
    expect(checkSelectors('* { box-sizing: border-box; }\n')[0]).toContain('must be scoped')
  })

  it('allows :root and at-rules', () => {
    expect(checkSelectors(':root { color: red; }\n@media (min-width: 10px) { .x { color: red; } }\n')).toEqual([])
  })
})
