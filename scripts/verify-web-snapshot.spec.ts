import { describe, expect, it } from 'vitest'
import { compareWebSnapshot } from './verify-web-snapshot.ts'

describe('verify-web-snapshot', () => {
  it('accepts equal rendered output', () => {
    expect(compareWebSnapshot('heading: A\n', 'heading: A\r\n')).toEqual([])
  })

  it('rejects different rendered output', () => {
    expect(compareWebSnapshot('heading: A\n', 'heading: B\n')[0]).toContain('differs')
  })
})
