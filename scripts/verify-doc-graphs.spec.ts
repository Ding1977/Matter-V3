import { describe, expect, it } from 'vitest'
import { checkDocGraph, renderDocGraph } from './verify-doc-graphs.ts'

const valid = {
  nodes: ['docs/AGENTS.md', 'docs/architecture.md'],
  edges: [{ from: 'docs/AGENTS.md', to: 'docs/architecture.md' }],
}

describe('verify-doc-graphs', () => {
  it('accepts a valid graph', () => {
    expect(checkDocGraph(valid)).toEqual([])
  })

  it('rejects an undeclared edge node', () => {
    expect(checkDocGraph({ ...valid, edges: [{ from: 'docs/AGENTS.md', to: 'docs/missing.md' }] })[0]).toContain('not a declared node')
  })

  it('rejects a self edge', () => {
    expect(checkDocGraph({ ...valid, edges: [{ from: 'docs/AGENTS.md', to: 'docs/AGENTS.md' }] })[0]).toContain('cannot point to itself')
  })

  it('rejects duplicate nodes', () => {
    expect(checkDocGraph({ nodes: ['a.md', 'a.md'], edges: [] })[0]).toContain('duplicate node')
  })

  it('renders a mermaid graph', () => {
    expect(renderDocGraph(valid)).toContain('docs_AGENTS_md --> docs_architecture_md')
  })
})
