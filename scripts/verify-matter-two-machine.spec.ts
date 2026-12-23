import { describe, expect, it } from 'vitest'
import { runProbes } from './verify-matter-two-machine.ts'

describe('verify-matter-two-machine', () => {
  it('reports every probe failure against an unreachable base URL', async () => {
    const results = await runProbes({ baseUrl: 'http://127.0.0.1:1' })
    expect(results.length).toBeGreaterThan(0)
    expect(results.every(result => !result.passed)).toBe(true)
  })
})
