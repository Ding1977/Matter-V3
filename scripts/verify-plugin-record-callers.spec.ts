import { describe, expect, it } from 'vitest'
import { findPluginRecordViolations } from './verify-plugin-record-callers.ts'

describe('verify-plugin-record-callers', () => {
  it('accepts a plugin record argument', () => {
    expect(findPluginRecordViolations('a.ts', 'ctx.plugin(child)\n')).toEqual([])
  })

  it('rejects a string argument', () => {
    expect(findPluginRecordViolations('a.ts', "ctx.plugin('child')\n")[0]).toContain('not a string')
  })

  it('rejects a missing argument', () => {
    expect(findPluginRecordViolations('a.ts', 'ctx.plugin()\n')[0]).toContain('needs a plugin record')
  })
})
