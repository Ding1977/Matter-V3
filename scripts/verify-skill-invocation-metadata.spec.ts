import { describe, expect, it } from 'vitest'
import { checkSkill } from './verify-skill-invocation-metadata.ts'

const FILE = '.agents/skills/example/SKILL.md'

describe('verify-skill-invocation-metadata', () => {
  it('accepts matching name and description', () => {
    const text = '---\nname: example\ndescription: 做某事时使用。\n---\n\n# Example\n'
    expect(checkSkill(FILE, text)).toEqual([])
  })

  it('rejects a name that does not match the directory', () => {
    const text = '---\nname: other\ndescription: 做某事时使用。\n---\n'
    expect(checkSkill(FILE, text)[0]).toContain('does not match directory')
  })

  it('rejects a missing description', () => {
    const text = '---\nname: example\n---\n'
    expect(checkSkill(FILE, text)[0]).toContain('missing "description"')
  })

  it('rejects non-boolean invocation flags', () => {
    const text = '---\nname: example\ndescription: 做某事时使用。\nuser-invocable: yes\n---\n'
    expect(checkSkill(FILE, text)[0]).toContain('must be a boolean')
  })
})
