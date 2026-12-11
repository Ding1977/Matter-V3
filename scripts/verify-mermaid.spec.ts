import { describe, expect, it } from 'vitest'
import { checkDiagram, extractMermaid, validateDiagram } from './verify-mermaid.ts'

describe('verify-mermaid', () => {
  it('extracts fenced diagrams with their line', () => {
    const text = '# Title\n\n```mermaid\nflowchart LR\n  A --> B\n```\n'
    expect(extractMermaid(text)).toEqual([{ line: 4, code: 'flowchart LR\n  A --> B' }])
  })

  it('ignores unclosed blocks', () => {
    const text = '```mermaid\nflowchart LR\n'
    expect(extractMermaid(text)).toEqual([])
  })

  it('accepts a known diagram kind', () => {
    expect(checkDiagram('sequenceDiagram\n  A->>B: x')).toEqual([])
  })

  it('rejects an unknown kind and an empty body', () => {
    expect(checkDiagram('notADiagram\n  x')[0]).toContain('unknown mermaid diagram kind')
    expect(checkDiagram('  ')[0]).toContain('empty mermaid diagram')
  })

  it('parses a valid pie diagram with the real parser', async () => {
    expect(await validateDiagram('pie title X\n  "A" : 1')).toEqual([])
  })

  it('parses a valid flowchart with the real parser', async () => {
    expect(await validateDiagram('flowchart LR\n  A --> B')).toEqual([])
  })

  it('rejects an invalid flowchart with the real parser', async () => {
    expect((await validateDiagram('flowchart LR\n  A -->')).length).toBeGreaterThan(0)
  })
})
