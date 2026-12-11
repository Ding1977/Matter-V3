import { describe, expect, it } from 'vitest'
import { checkModelExperience } from './verify-package-readme-model-experience.ts'

const valid = `# A

## Summary

Short.

## Model Experience

#### What the model sees

Nothing.

#### Token effect

None.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

- None.
`

describe('verify-package-readme-model-experience', () => {
  it('accepts the required section order', () => {
    expect(checkModelExperience('a/README.md', valid)).toEqual([])
  })

  it('rejects a wrong tail order', () => {
    const text = valid.replace('## Known Limitations and Deferred Work', '## Extra').concat('\n## Known Limitations and Deferred Work\n\n- x\n')
    expect(checkModelExperience('a/README.md', text)[0]).toContain('final H2 sections')
  })

  it('rejects missing H4 fields', () => {
    expect(checkModelExperience('a/README.md', valid.replace('#### Token effect', '#### Other'))[0]).toContain('H4 sections')
  })
})
