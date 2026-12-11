import { describe, expect, it } from 'vitest'
import { extractTsFences } from './verify-doc-typecheck.ts'

describe('verify-doc-typecheck', () => {
  it('extracts compilable ts fences with their line', () => {
    const text = '# Title\n\n```ts\nconst a: number = 1\n```\n'
    expect(extractTsFences(text)).toEqual([{ line: 4, code: 'const a: number = 1' }])
  })

  it('skips opt-out and non-ts fences', () => {
    const text = '```ts ignore-check\nx\n```\n\n```ts type-equiv\ny\n```\n\n```js\nz\n```\n'
    expect(extractTsFences(text)).toEqual([])
  })

  it('captures the body between fences only', () => {
    const text = '```ts\na\nb\n```\nafter\n'
    expect(extractTsFences(text)[0].code).toBe('a\nb')
  })
})
