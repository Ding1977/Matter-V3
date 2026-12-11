import { describe, expect, it } from 'vitest'
import { checkPrompt } from './verify-translation-prompt.ts'

describe('verify-translation-prompt', () => {
  it('accepts a complete prompt', () => {
    expect(checkPrompt('{{source_language}} {{target_language}} {{content}}')).toEqual([])
  })

  it('reports missing placeholders', () => {
    expect(checkPrompt('{{content}}')).toEqual([
      'missing placeholder {{source_language}}',
      'missing placeholder {{target_language}}',
    ])
  })

  it('rejects TODO residue', () => {
    expect(checkPrompt('{{source_language}} {{target_language}} {{content}} TODO')).toContain('prompt still contains TODO')
  })
})
