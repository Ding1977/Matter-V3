import { describe, expect, it } from 'vitest'
import { checkClientDomainGraph, layerOf } from './verify-client-domain-graph.ts'

describe('verify-client-domain-graph', () => {
  it('detects layers from paths', () => {
    expect(layerOf('/p/src/client/contract/a.ts')).toBe('contract')
    expect(layerOf('/p/src/client/domain/a.ts')).toBe('domain')
    expect(layerOf('/p/src/client/apply/a.ts')).toBe('apply')
    expect(layerOf('/p/src/server/a.ts')).toBeNull()
  })

  it('allows contract -> contract, domain -> contract, apply -> domain', () => {
    const files = [
      { path: '/p/src/client/contract/a.ts', text: "import type { X } from './b.ts'" },
      { path: '/p/src/client/domain/a.ts', text: "import type { X } from '../contract/a.ts'" },
      { path: '/p/src/client/apply/a.ts', text: "import { x } from '../domain/a.ts'" },
    ]
    expect(checkClientDomainGraph(files)).toEqual([])
  })

  it('rejects contract -> domain', () => {
    const files = [{ path: '/p/src/client/contract/a.ts', text: "import { x } from '../domain/a.ts'" }]
    expect(checkClientDomainGraph(files)[0]).toContain('contract must not import domain')
  })

  it('rejects domain -> apply', () => {
    const files = [{ path: '/p/src/client/domain/a.ts', text: "import { x } from '../apply/a.ts'" }]
    expect(checkClientDomainGraph(files)[0]).toContain('domain must not import apply')
  })
})
