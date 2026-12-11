import { describe, expect, it } from 'vitest'
import { checkV3Events } from './verify-v3-event-vocabulary.ts'

const valid = [{ name: 'session.start', version: 3, payload: ['id', 'parent'] }]

describe('verify-v3-event-vocabulary', () => {
  it('accepts a valid vocabulary', () => {
    expect(checkV3Events(valid)).toEqual([])
  })

  it('rejects a non-v3 event', () => {
    expect(checkV3Events([{ ...valid[0], version: 2 }])[0]).toContain('version must be 3')
  })

  it('rejects a malformed name', () => {
    expect(checkV3Events([{ ...valid[0], name: 'SessionStart' }])[0]).toContain('dotted lowercase')
  })

  it('rejects duplicate events and payload fields', () => {
    const events = [valid[0], { ...valid[0], payload: ['id', 'id'] }]
    const errors = checkV3Events(events)
    expect(errors.some(error => error.includes('duplicate event'))).toBe(true)
    expect(errors.some(error => error.includes('duplicate payload field'))).toBe(true)
  })
})
