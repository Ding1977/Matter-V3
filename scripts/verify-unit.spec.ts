import { describe, expect, it } from 'vitest'
import { LANE } from './verify-unit.ts'

describe('verify-unit', () => {
  it('scopes the unit lane to library specs', () => {
    expect(LANE.filters).toEqual(['scripts/lib'])
  })

  it('does not pin explicit spec files', () => {
    expect(LANE.files).toBeUndefined()
  })
})
