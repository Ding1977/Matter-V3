import { describe, expect, it } from 'vitest'
import { checkPair } from './verify-translation-pairing.ts'

describe('verify-translation-pairing', () => {
  it('accepts structurally aligned pairs', () => {
    expect(checkPair('# Title\n\ntext\n\n```ts\nx\n```\n', '# 标题\n\n文本\n\n```ts\nx\n```\n')).toEqual([])
  })

  it('rejects a line-count mismatch', () => {
    expect(checkPair('# Title\ntext\n', '# 标题\n')).toEqual(['line count differs: 2 vs 1'])
  })

  it('rejects a heading mismatch', () => {
    expect(checkPair('# Title\n## A\n', '# 标题\n### A\n')[0]).toContain('heading structure differs')
  })

  it('rejects a fence mismatch', () => {
    expect(checkPair('# T\n```ts\nx\n```\n', '# T\nx\nx\nx\nx\n').some(error => error.includes('fenced'))).toBe(true)
  })
})
