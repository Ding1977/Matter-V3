import { describe, expect, it } from 'vitest'
import { checkCordisApi, renderCordisApi } from './verify-cordis-api.ts'

const valid = {
  contexts: [{ name: 'Context', methods: [{ name: 'on', signature: 'on(event: string): Disposable' }] }],
}

describe('verify-cordis-api', () => {
  it('accepts a valid API source', () => {
    expect(checkCordisApi(valid)).toEqual([])
  })

  it('rejects a non-PascalCase context', () => {
    expect(checkCordisApi({ contexts: [{ name: 'context', methods: valid.contexts[0].methods }] })[0]).toContain('PascalCase')
  })

  it('rejects a missing signature parentheses', () => {
    expect(checkCordisApi({ contexts: [{ name: 'Context', methods: [{ name: 'on', signature: 'on' }] }] })[0]).toContain('parentheses')
  })

  it('renders method rows', () => {
    expect(renderCordisApi(valid)).toContain('| `on` | `on(event: string): Disposable` |')
  })
})
