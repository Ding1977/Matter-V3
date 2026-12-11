import { describe, expect, it } from 'vitest'
import { checkWorkflowGuest, renderWorkflowGuest } from './verify-workflow-guest.ts'

const valid = {
  guest: 'workflow',
  version: 1,
  handlers: [{ name: 'run', input: 'TaskInput', output: 'TaskResult' }],
}

describe('verify-workflow-guest', () => {
  it('accepts a valid guest source', () => {
    expect(checkWorkflowGuest(valid)).toEqual([])
  })

  it('rejects a duplicate handler', () => {
    expect(checkWorkflowGuest({ ...valid, handlers: [valid.handlers[0], valid.handlers[0]] })[0]).toContain('duplicate handler')
  })

  it('rejects a missing input/output', () => {
    const errors = checkWorkflowGuest({ ...valid, handlers: [{ name: 'run' }] })
    expect(errors.some(error => error.includes('input must be non-empty'))).toBe(true)
    expect(errors.some(error => error.includes('output must be non-empty'))).toBe(true)
  })

  it('renders a deterministic guest source', () => {
    expect(renderWorkflowGuest(valid)).toContain("handlers: ['run']")
  })
})
