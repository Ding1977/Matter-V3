import { describe, expect, it } from 'vitest'
import { add, isEven } from '../src/math.ts'

describe('math fixture', () => {
  it('adds', () => {
    expect(add(2, 3)).toBe(5)
  })

  it('detects even values', () => {
    expect(isEven(4)).toBe(true)
    expect(isEven(3)).toBe(false)
  })
})
