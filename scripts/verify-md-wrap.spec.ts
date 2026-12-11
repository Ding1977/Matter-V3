import { describe, expect, it } from 'vitest'
import { findHardWraps } from './verify-md-wrap.ts'

describe('verify-md-wrap', () => {
  it('accepts one physical line per paragraph', () => {
    expect(findHardWraps('# Title\n\nOne line paragraph.\n\nAnother line.\n')).toEqual([])
  })

  it('rejects a hard-wrapped paragraph', () => {
    expect(findHardWraps('One line\ncontinues here.\n')).toEqual([
      { line: 1, text: 'One line' },
    ])
  })

  it('ignores code blocks, tables, and frontmatter', () => {
    const text = ['---', 'title: x', '---', '', '```ts', 'const a = 1', 'const b = 2', '```', '', '| a | b |', '|---|---|', '| 1 | 2 |', ''].join('\n')
    expect(findHardWraps(text)).toEqual([])
  })

  it('checks paragraphs inside list items', () => {
    expect(findHardWraps('- first line\n  second line\n')).toHaveLength(1)
  })
})
