import { describe, expect, it } from 'vitest'
import { LANE } from './verify-test.ts'

describe('verify-test', () => {
  it('runs the whole configured suite', () => {
    expect(LANE.files).toBeUndefined()
    expect(LANE.filters).toBeUndefined()
  })
})
