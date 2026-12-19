import { describe, expect, it } from 'vitest'
import { gatesForMode } from './run-gates.ts'

describe('run-gates graphs', () => {
  it('defines the documentation aggregate', () => {
    const ids = gatesForMode('doc-quick').map(gate => gate.id)
    expect(ids).toEqual([
      'markdown-wrap',
      'markdown-links',
      'doc-budgets',
      'doc-refs',
      'concrete-terms',
      'doc-reachability',
      'subsystem-pages',
      'archived-agent-notes',
      'agent-note-format',
      'agent-note-classification',
      'skill-invocation-metadata',
    ])
  })

  it('adds build-free diagram, fence, pairing, and reference checks to doc-sync', () => {
    const ids = gatesForMode('doc-sync').map(gate => gate.id)
    for (const gate of ['mermaid', 'doc-typecheck', 'translation-pairing', 'public-repository-links', 'repository-references', 'type-equiv']) {
      expect(ids).toContain(gate)
    }
  })

  it('defines the hygiene aggregate', () => {
    expect(gatesForMode('hygiene').map(gate => gate.id)).toEqual([
      'typecheck',
      'empty-catch',
      'typescript-compiler',
      'compiler-parity',
      'no-unknown-casts',
      'no-nested-ternary',
      'no-top-level-await',
      'duplication',
      'export-jsdoc',
      'no-secrets',
      'gate-selfcheck',
    ])
  })

  it('defines check-all with the parity gates and no duplicate ids', () => {
    const ids = gatesForMode('check-all').map(gate => gate.id)
    expect(ids).toEqual(expect.arrayContaining(['build', 'docs-site-build', 'docs-site-projection', 'provider-data', 'build:web', 'typert-contracts', 'source-compat-smokes', 'native-system', 'windows-site', 'lint', 'unit', 'test', 'coverage-exempt-heavy', 'duplication']))
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('rejects unknown modes', () => {
    expect(() => gatesForMode('nope')).toThrow('unknown mode')
  })

  it('defines the packages aggregate', () => {
    expect(gatesForMode('packages').map(gate => gate.id)).toEqual([
      'package-meta',
      'version-sync',
      'package-exports',
      'package-scripts',
      'locale-dictionaries',
      'rescope-vendor',
      'package-files',
      'package-engines',
      'package-repository',
      'package-publish-config',
      'package-keywords',
      'workspace-config',
      'package-paths',
      'package-dependencies',
      'constraints',
      'runtime-closure',
      'optional-dependency-imports',
      'tsconfig-paths',
      'npm-install-layout',
      'node-next-types',
      'publint',
      'product-use',
      'default-product-isolation',
      'package-readme-summaries',
      'package-readme-model-experience',
      'package-readme-limitations',
      'client-domain-graph',
      'client-packages',
      'client-route-resolution',
      'plugin-entry-exports',
      'plugin-record-callers',
      'client-package-consumer-types',
      'config-source-ownership',
      'application-entrypoints',
      'cordis-config',
      'cordis-root',
      'no-bare-dispatcher',
      'theme-attributes',
      'css-selectors',
      'locale-metadata',
      'client-ui-i18n',
      'matter-sql-boundary',
      'matter-single-write',
      'matter-content-contract',
      'matter-authorization-branch',
      'matter-credential-storage',
      'matter-revocation',
      'matter-presence-memory',
      'matter-standalone-isolation',
    ])
  })

  it('defines the catalogs aggregate', () => {
    expect(gatesForMode('catalogs').map(gate => gate.id)).toEqual([
      'dependency-catalog',
      'module-graph',
      'tool-catalog',
      'config-catalog',
      'session-format-catalog',
      'persistence-catalog',
      'cordis-catalog',
      'cli-help',
      'v3-event-vocabulary',
      'workflow-guest',
      'cordis-api',
      'cordis-inspect-catalog',
      'client-catalog',
      'plugin-packages',
      'cordis-surface',
      'doc-graphs',
      'config-values',
      'official-bundle-catalog',
      'doc-site-fragments',
    ])
  })

  it('defines the tests aggregate', () => {
    expect(gatesForMode('tests').map(gate => gate.id)).toEqual([
      'coverage',
      'coverage-exempt-heavy',
      'expected-output',
      'snapshot',
      'node-compat',
      'bench',
      'built-bin-smoke',
      'cli-lazy-search-startup-smoke',
      'web-snapshot',
    ])
  })

  it('defines the governance aggregate', () => {
    expect(gatesForMode('governance').map(gate => gate.id)).toEqual([
      'upgrade-guides',
      'persistence-changes',
      'persistence-formats',
      'persistence-releases',
      'session-format-status',
      'translation-prompt',
      'package-licenses',
      'installer-locales',
      'approval-policy',
      'issue-management',
      'stale-pull-requests',
      'release',
    ])
  })
})
