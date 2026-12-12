import { describe, expect, it } from 'vitest'
import { resolveDocLink, reachableDocs } from './verify-doc-reachability.ts'

describe('verify-doc-graphs', () => {
  it('resolves relative documentation links', () => {
    expect(resolveDocLink('docs/AGENTS.md', 'architecture.md')).toBe('docs/architecture.md')
    expect(resolveDocLink('docs/AGENTS.md', 'subsystems/README.md#x')).toBe('docs/subsystems/README.md')
    expect(resolveDocLink('docs/AGENTS.md', 'https://example.com/x.md')).toBeNull()
    expect(resolveDocLink('docs/AGENTS.md', '../../outside.md')).toBeNull()
  })

  it('walks links transitively and skips missing files', () => {
    const files: Record<string, string> = {
      'AGENTS.md': '[docs](docs/AGENTS.md)',
      'docs/AGENTS.md': '[a](a.md)',
      'docs/a.md': '[b](b.md)',
      'docs/b.md': 'end',
      'docs/orphan.md': 'orphan',
    }
    const reachable = reachableDocs(file => files[file] ?? null)
    expect([...reachable].sort()).toEqual(['AGENTS.md', 'docs/AGENTS.md', 'docs/a.md', 'docs/b.md'])
    expect(reachable.has('docs/orphan.md')).toBe(false)
  })
})
