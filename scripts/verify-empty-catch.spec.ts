import { describe, expect, it } from 'vitest'
import { findEmptyCatches } from './verify-empty-catch.ts'

describe('verify-empty-catch', () => {
  it('accepts a named, explained empty catch', () => {
    expect(findEmptyCatches('a.ts', 'try { x() } catch (_missing) { // missing is harmless\n}')).toEqual([])
  })

  it('rejects an unnamed empty catch', () => {
    expect(findEmptyCatches('a.ts', 'try { x() } catch { // reason\n}')[0]).toContain('bind the expected failure')
  })

  it('rejects an unexplained empty catch', () => {
    expect(findEmptyCatches('a.ts', 'try { x() } catch (_missing) {}')[0]).toContain('must state why')
  })

  it('ignores a catch that handles the failure', () => {
    expect(findEmptyCatches('a.ts', 'try { x() } catch (_missing) { report() }')).toEqual([])
  })
})
