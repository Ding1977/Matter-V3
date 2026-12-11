import { describe, expect, it } from 'vitest'
import type { PackageInfo } from './lib/packages.ts'
import { checkRepository } from './verify-package-repository.ts'

const pkg: PackageInfo = {
  dir: '/p/a',
  rel: 'a',
  manifest: { name: '@demo/a', private: false, repository: { type: 'git', url: 'git+https://github.com/deepseek-ai/deepseek-harness.git' } },
}

describe('verify-package-repository', () => {
  it('accepts a git repository object', () => {
    expect(checkRepository(pkg)).toEqual([])
  })

  it('accepts a repository string', () => {
    expect(checkRepository({ ...pkg, manifest: { ...pkg.manifest, repository: 'https://github.com/deepseek-ai/deepseek-harness' } })).toEqual([])
  })

  it('rejects a missing repository', () => {
    expect(checkRepository({ ...pkg, manifest: { ...pkg.manifest, repository: undefined } })[0]).toContain('needs repository')
  })

  it('rejects a non-git url', () => {
    expect(checkRepository({ ...pkg, manifest: { ...pkg.manifest, repository: { type: 'git', url: 'ftp://x' } } })[0]).toContain('not a git URL')
  })
})
