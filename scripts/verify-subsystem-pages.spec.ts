import { describe, expect, it } from 'vitest'
import { checkSubsystemIndex, checkSubsystemPage } from './verify-subsystem-pages.ts'

const valid = '# X\n\n## 职责\n\nA.\n\n## 类型定义\n\nB.\n\n## 语义\n\nC.\n\n## 已知限制\n\n- D.\n'

describe('verify-subsystem-pages', () => {
  it('accepts a complete page', () => {
    expect(checkSubsystemPage('gate-runner.md', valid)).toEqual([])
  })

  it('rejects missing sections', () => {
    expect(checkSubsystemPage('gate-runner.md', '# X\n')[0]).toContain('missing ## 职责')
  })

  it('requires index links', () => {
    expect(checkSubsystemIndex('[gate](gate-runner.md)', ['gate-runner.md'])).toEqual([])
    expect(checkSubsystemIndex('no link', ['gate-runner.md'])[0]).toContain('not linked')
  })
})
