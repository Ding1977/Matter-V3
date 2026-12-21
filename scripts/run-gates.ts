import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { tscArgs } from './lib/tsc.ts'

/** One command in an aggregate's gate graph. */
export interface Gate {
  id: string
  label: string
  command: string[]
  needs?: string[]
  after?: string[]
}

/** Final status of one gate process. */
export type Status = 'passed' | 'failed' | 'skipped'

const NODE = process.execPath

/** Build a gate that runs a TypeScript checker through tsx. */
function tsx(id: string, label: string, script: string, options: Partial<Gate> = {}): Gate {
  return { id, label, command: [NODE, '--import', 'tsx', `scripts/${script}`], ...options }
}

/** The gate graph for each supported aggregate. */
export function gatesForMode(mode: string): Gate[] {
  const docsQuick = [
    tsx('markdown-wrap', 'markdown wrap', 'verify-md-wrap.ts'),
    tsx('markdown-links', 'markdown links', 'verify-md-links.ts'),
    tsx('doc-budgets', 'documentation budgets', 'verify-doc-budgets.ts'),
    tsx('doc-refs', 'documentation references', 'verify-doc-refs.ts'),
    tsx('concrete-terms', 'concrete terms', 'verify-concrete-terms.ts'),
    tsx('doc-reachability', 'documentation reachability', 'verify-doc-reachability.ts'),
    tsx('subsystem-pages', 'subsystem pages', 'verify-subsystem-pages.ts'),
    tsx('archived-agent-notes', 'archived Agent Notes', 'verify-archived-agent-notes.ts'),
    tsx('agent-note-format', 'Agent Note format', 'verify-agent-note-format.ts'),
    tsx('agent-note-classification', 'Agent Note classification', 'verify-agent-note-classification.ts'),
    tsx('skill-invocation-metadata', 'Skill invocation metadata', 'verify-skill-invocation-metadata.ts'),
  ]
  switch (mode) {
    case 'doc-quick':
      return docsQuick
    case 'doc-sync':
      return [
        ...docsQuick,
        tsx('mermaid', 'mermaid diagrams', 'verify-mermaid.ts'),
        tsx('doc-typecheck', 'documentation TypeScript fences', 'verify-doc-typecheck.ts'),
        tsx('translation-pairing', 'translation pairing', 'verify-translation-pairing.ts'),
        tsx('public-repository-links', 'public repository links', 'verify-public-repository-links.ts'),
        tsx('repository-references', 'repository references', 'verify-repository-references.ts'),
        tsx('type-equiv', 'type equivalence', 'verify-type-equiv.ts'),
        tsx('doc-standard-tests', 'doc-standard self-tests', 'verify-doc-standard-tests.ts'),
      ]
    case 'hygiene':
      return [
        {
          id: 'typecheck',
          label: 'TypeScript typecheck',
          command: tscArgs(['--noEmit']),
        },
        tsx('empty-catch', 'empty catch clauses', 'verify-empty-catch.ts'),
        tsx('typescript-compiler', 'TypeScript compiler entry', 'verify-typescript-compiler.ts'),
        tsx('compiler-parity', 'compiler parity', 'verify-compiler-parity.ts'),
        tsx('no-unknown-casts', 'unknown casts', 'verify-no-unknown-casts.ts'),
        tsx('no-nested-ternary', 'nested ternaries', 'verify-no-nested-ternary.ts'),
        tsx('no-top-level-await', 'top-level await', 'verify-no-top-level-await.ts'),
        tsx('duplication', 'code duplication', 'verify-duplication.ts'),
        tsx('export-jsdoc', 'export JSDoc', 'verify-export-jsdoc.ts'),
        tsx('no-secrets', 'committed secrets', 'verify-no-secrets.ts'),
        tsx('gate-selfcheck', 'gate self-tests exist', 'verify-gate-selfcheck.ts'),
      ]
    case 'packages':
      return [
        tsx('package-meta', 'package metadata', 'verify-package-meta.ts'),
        tsx('version-sync', 'package version sync', 'verify-version-sync.ts'),
        tsx('package-exports', 'package exports', 'verify-package-exports.ts'),
        tsx('package-scripts', 'package scripts', 'verify-package-scripts.ts'),
        tsx('locale-dictionaries', 'locale dictionaries', 'verify-locale-dictionaries.ts'),
        tsx('rescope-vendor', 'vendor rescope', 'verify-rescope-vendor.ts'),
        tsx('package-files', 'package files', 'verify-package-files.ts'),
        tsx('package-engines', 'package engines', 'verify-package-engines.ts'),
        tsx('package-repository', 'package repository', 'verify-package-repository.ts'),
        tsx('package-publish-config', 'package publish config', 'verify-package-publish-config.ts'),
        tsx('package-keywords', 'package keywords', 'verify-package-keywords.ts'),
        tsx('workspace-config', 'workspace config', 'verify-workspace-config.ts'),
        tsx('package-paths', 'package paths', 'verify-package-paths.ts'),
        tsx('package-dependencies', 'package dependencies', 'verify-package-dependencies.ts'),
        tsx('constraints', 'workspace constraints', 'verify-constraints.ts'),
        tsx('runtime-closure', 'runtime closure', 'verify-runtime-closure.ts'),
        tsx('optional-dependency-imports', 'optional dependency imports', 'verify-optional-dependency-imports.ts'),
        tsx('tsconfig-paths', 'tsconfig paths', 'verify-tsconfig-paths.ts'),
        tsx('npm-install-layout', 'npm install layout', 'verify-npm-install-layout.ts'),
        tsx('node-next-types', 'NodeNext types', 'verify-node-next-types.ts'),
        tsx('publint', 'publint', 'verify-publint.ts'),
        tsx('product-use', 'product classification', 'verify-product-use.ts'),
        tsx('default-product-isolation', 'default product isolation', 'verify-default-product-isolation.ts'),
        tsx('package-readme-summaries', 'package README summaries', 'verify-package-readme-summaries.ts'),
        tsx('package-readme-model-experience', 'package README model experience', 'verify-package-readme-model-experience.ts'),
        tsx('package-readme-limitations', 'package README limitations', 'verify-package-readme-limitations.ts'),
        tsx('client-domain-graph', 'client domain graph', 'verify-client-domain-graph.ts'),
        tsx('client-packages', 'client packages', 'verify-client-packages.ts'),
        tsx('client-route-resolution', 'client route resolution', 'verify-client-route-resolution.ts'),
        tsx('plugin-entry-exports', 'plugin entry exports', 'verify-plugin-entry-exports.ts'),
        tsx('plugin-record-callers', 'plugin record callers', 'verify-plugin-record-callers.ts'),
        tsx('client-package-consumer-types', 'client consumer types', 'verify-client-package-consumer-types.ts'),
        tsx('config-source-ownership', 'config source ownership', 'verify-config-source-ownership.ts'),
        tsx('application-entrypoints', 'application entrypoints', 'verify-application-entrypoints.ts'),
        tsx('cordis-config', 'Cordis config', 'verify-cordis-config.ts'),
        tsx('cordis-root', 'Cordis root reads', 'verify-cordis-root.ts'),
        tsx('no-bare-dispatcher', 'bare dispatchers', 'verify-no-bare-dispatcher.ts'),
        tsx('theme-attributes', 'theme attributes', 'verify-theme-attributes.ts'),
        tsx('css-selectors', 'scoped CSS selectors', 'verify-css-selectors.ts'),
        tsx('locale-metadata', 'locale metadata', 'verify-locale-metadata.ts'),
        tsx('client-ui-i18n', 'client UI i18n', 'verify-client-ui-i18n.ts'),
        tsx('matter-sql-boundary', 'Matter SQL boundary', 'verify-matter-sql-boundary.ts'),
        tsx('matter-single-write', 'Matter single write path', 'verify-matter-single-write.ts'),
        tsx('matter-content-contract', 'Matter content contract', 'verify-matter-content-contract.ts'),
        tsx('matter-authorization-branch', 'Matter authorization branch', 'verify-matter-authorization-branch.ts'),
        tsx('matter-credential-storage', 'Matter credential storage', 'verify-matter-credential-storage.ts'),
        tsx('matter-revocation', 'Matter membership revocation', 'verify-matter-revocation.ts'),
        tsx('matter-presence-memory', 'Matter presence stays in memory', 'verify-matter-presence-memory.ts'),
        tsx('matter-standalone-isolation', 'Matter standalone service isolation', 'verify-matter-standalone-isolation.ts'),
      ]
    case 'catalogs':
      return [
        tsx('dependency-catalog', 'dependency catalog', 'verify-dependency-catalog.ts'),
        tsx('module-graph', 'module graph', 'verify-module-graph.ts'),
        tsx('tool-catalog', 'tool catalog', 'verify-tool-catalog.ts'),
        tsx('config-catalog', 'config catalog', 'verify-config-catalog.ts'),
        tsx('session-format-catalog', 'session format catalog', 'verify-session-format-catalog.ts'),
        tsx('persistence-catalog', 'persistence catalog', 'verify-persistence-catalog.ts'),
        tsx('cordis-catalog', 'Cordis catalog', 'verify-cordis-catalog.ts'),
        tsx('cli-help', 'CLI help', 'verify-cli-help.ts'),
        tsx('v3-event-vocabulary', 'v3 event vocabulary', 'verify-v3-event-vocabulary.ts'),
        tsx('workflow-guest', 'workflow guest', 'verify-workflow-guest.ts'),
        tsx('cordis-api', 'Cordis API reference', 'verify-cordis-api.ts'),
        tsx('cordis-inspect-catalog', 'Cordis inspect catalog', 'verify-cordis-inspect-catalog.ts'),
        tsx('client-catalog', 'client component catalog', 'verify-client-catalog.ts'),
        tsx('plugin-packages', 'plugin package list', 'verify-plugin-packages.ts'),
        tsx('cordis-surface', 'Cordis surface catalog', 'verify-cordis-surface.ts'),
        tsx('doc-graphs', 'documentation graph', 'verify-doc-graphs.ts'),
        tsx('config-values', 'config enum values', 'verify-config-values.ts'),
        tsx('official-bundle-catalog', 'official bundle catalog', 'verify-official-bundle-catalog.ts'),
        tsx('doc-site-fragments', 'documentation site fragments', 'verify-doc-site-fragments.ts'),
      ]
    case 'tests':
      return [
        tsx('coverage', 'fixture coverage', 'verify-coverage.ts'),
        tsx('coverage-exempt-heavy', 'heavy coverage exemptions', 'verify-coverage-exempt-heavy.ts'),
        tsx('expected-output', 'expected output', 'verify-expected-output.ts'),
        tsx('snapshot', 'fixture snapshots', 'verify-snapshot.ts'),
        tsx('node-compat', 'Node compatibility', 'verify-node-compat.ts'),
        tsx('bench', 'fixture benchmark', 'verify-bench.ts'),
        tsx('built-bin-smoke', 'built artifact smoke', 'verify-built-bin-smoke.ts'),
        tsx('cli-lazy-search-startup-smoke', 'CLI lazy-search startup smoke', 'verify-cli-lazy-search-startup-smoke.ts'),
        tsx('web-snapshot', 'web snapshot', 'verify-web-snapshot.ts'),
      ]
    case 'check-all':
      return [
        ...gatesForMode('doc-sync'),
        ...gatesForMode('hygiene'),
        ...gatesForMode('packages'),
        ...gatesForMode('catalogs'),
        ...gatesForMode('tests'),
        ...gatesForMode('governance'),
        tsx('build', 'TypeScript build', 'verify-build.ts'),
        tsx('docs-site-build', 'docs site build', 'verify-docs-site-build.ts'),
        tsx('docs-site-projection', 'docs site projection', 'verify-docs-site-projection.ts', {
          needs: ['docs-site-build'],
        }),
        tsx('provider-data', 'provider metadata', 'verify-provider-data.ts'),
        tsx('build:web', 'web frontend build', 'verify-build-web.ts'),
        tsx('typert-contracts', 'contract declarations', 'verify-typert-contracts.ts'),
        tsx('source-compat-smokes', 'source compatibility snapshots', 'verify-source-compat-smokes.ts'),
        tsx('native-system', 'native system target', 'verify-native-system.ts'),
        tsx('windows-site', 'Windows site portability', 'verify-windows-site.ts', { needs: ['docs-site-build'] }),
        tsx('lint', 'project lint', 'verify-lint.ts'),
        tsx('unit', 'unit suite', 'verify-unit.ts'),
        tsx('test', 'full test suite', 'verify-test.ts'),
      ]
    case 'governance':
      return [
        tsx('upgrade-guides', 'upgrade guides', 'verify-upgrade-guides.ts'),
        tsx('persistence-changes', 'persistence change history', 'verify-persistence-changes.ts'),
        tsx('persistence-formats', 'persistence format references', 'verify-persistence-formats.ts'),
        tsx('persistence-releases', 'persistence release comparisons', 'verify-persistence-releases.ts'),
        tsx('session-format-status', 'session format status', 'verify-session-format-status.ts'),
        tsx('translation-prompt', 'translation prompt', 'verify-translation-prompt.ts'),
        tsx('package-licenses', 'package licenses', 'verify-dsh-package-licenses.ts'),
        tsx('installer-locales', 'installer locales', 'verify-installer-locales.ts'),
        tsx('approval-policy', 'approval policy', 'verify-approval-policy.ts'),
        tsx('issue-management', 'issue management', 'verify-issue-management.ts'),
        tsx('stale-pull-requests', 'stale pull requests', 'verify-stale-pull-requests.ts'),
        tsx('release', 'release verification', 'verify-release.ts'),
      ]
    default:
      throw new Error(`run-gates: unknown mode ${JSON.stringify(mode)}`)
  }
}

/** Display symbol for one gate status. */
function statusSymbol(status: Status): string {
  if (status === 'passed') return '✓'
  if (status === 'skipped') return '-'
  return '✗'
}

/** Run one gate, buffering output so a passing aggregate stays quiet. */
function runGate(gate: Gate): Promise<Status> {
  return new Promise(resolve => {
    const child = spawn(gate.command[0], gate.command.slice(1), {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    child.stdout.on('data', chunk => {
      output += String(chunk)
    })
    child.stderr.on('data', chunk => {
      output += String(chunk)
    })
    child.on('error', error => {
      console.error(`run-gates: ${gate.id} failed to start: ${error.message}`)
      resolve('failed')
    })
    child.on('close', code => {
      if (code === 0) {
        resolve('passed')
        return
      }
      if (code === 2) {
        process.stderr.write(output)
        resolve('skipped')
        return
      }
      console.error(`run-gates: ${gate.id} failed (${gate.label})`)
      process.stderr.write(output)
      resolve('failed')
    })
  })
}

/** Run an aggregate with bounded concurrency and dependency ordering. */
export async function runAggregate(mode: string): Promise<number> {
  const gates = gatesForMode(mode)
  if (gates.length === 0) {
    console.error(`run-gates: ${mode} has no gates`)
    return 1
  }
  const ids = new Set(gates.map(gate => gate.id))
  for (const gate of gates) {
    for (const dependency of [...(gate.needs ?? []), ...(gate.after ?? [])]) {
      if (!ids.has(dependency)) {
        console.error(`run-gates: ${gate.id} references unknown gate ${dependency}`)
        return 1
      }
    }
  }

  const concurrency = Number.parseInt(process.env.DSH_GATE_CONCURRENCY ?? '8', 10)
  const failFast = process.env.DSH_GATE_FAIL_FAST === '1'
  const results = new Map<string, Status>()
  const pending = new Set(gates.map(gate => gate.id))
  const running = new Set<Promise<void>>()
  let failed = false

  const start = (gate: Gate): void => {
    pending.delete(gate.id)
    console.log(`run-gates: > ${gate.id} (${gate.label})`)
    const started = Date.now()
    const task = runGate(gate).then(status => {
      results.set(gate.id, status)
      if (status === 'failed') failed = true
      console.log(`run-gates: ${statusSymbol(status)} ${gate.id} (${Date.now() - started}ms)`)
    })
    running.add(task)
    void task.finally(() => running.delete(task))
  }

  while (pending.size > 0 || running.size > 0) {
    let progressed = false
    for (const gate of gates) {
      if (!pending.has(gate.id)) continue
      const needs = gate.needs ?? []
      const after = gate.after ?? []
      if (needs.some(id => results.get(id) === 'failed' || results.get(id) === 'skipped')) {
        results.set(gate.id, 'skipped')
        pending.delete(gate.id)
        console.log(`run-gates: - ${gate.id} (dependency did not pass)`)
        progressed = true
        continue
      }
      if (failFast && failed) {
        results.set(gate.id, 'skipped')
        pending.delete(gate.id)
        console.log(`run-gates: - ${gate.id} (fail fast)`)
        progressed = true
        continue
      }
      const ready = needs.every(id => results.get(id) === 'passed') && after.every(id => results.has(id))
      if (ready && running.size < concurrency) {
        start(gate)
        progressed = true
      }
    }
    if (running.size > 0) {
      await Promise.race(running)
      continue
    }
    if (!progressed) {
      for (const id of pending) {
        console.error(`run-gates: ${id} cannot start; dependency cycle`)
        results.set(id, 'failed')
        failed = true
      }
      break
    }
  }

  return failed ? 1 : 0
}

/** CLI entry. */
export async function main(argv: string[]): Promise<void> {
  const mode = argv[0]
  const rootIndex = argv.indexOf('--packages-root')
  if (rootIndex !== -1 && argv[rootIndex + 1] !== undefined) {
    process.env.PACKAGES_ROOT = argv[rootIndex + 1]
  }
  const vendorIndex = argv.indexOf('--vendor-root')
  if (vendorIndex !== -1 && argv[vendorIndex + 1] !== undefined) {
    process.env.VENDOR_ROOT = argv[vendorIndex + 1]
  }
  const catalogIndex = argv.indexOf('--catalog-root')
  if (catalogIndex !== -1 && argv[catalogIndex + 1] !== undefined) {
    process.env.CATALOG_ROOT = argv[catalogIndex + 1]
  }
  const sourceIndex = argv.indexOf('--catalog-source-root')
  if (sourceIndex !== -1 && argv[sourceIndex + 1] !== undefined) {
    process.env.CATALOG_SOURCE_ROOT = argv[sourceIndex + 1]
  }
  const builtIndex = argv.indexOf('--built-bin-root')
  if (builtIndex !== -1 && argv[builtIndex + 1] !== undefined) {
    process.env.BUILT_BIN_ROOT = argv[builtIndex + 1]
  }
  const guideIndex = argv.indexOf('--upgrade-guide-root')
  if (guideIndex !== -1 && argv[guideIndex + 1] !== undefined) {
    process.env.UPGRADE_GUIDE_ROOT = argv[guideIndex + 1]
  }
  const persistenceIndex = argv.indexOf('--persistence-root')
  if (persistenceIndex !== -1 && argv[persistenceIndex + 1] !== undefined) {
    process.env.PERSISTENCE_ROOT = argv[persistenceIndex + 1]
  }
  const formatsIndex = argv.indexOf('--persistence-formats-root')
  if (formatsIndex !== -1 && argv[formatsIndex + 1] !== undefined) {
    process.env.PERSISTENCE_FORMATS_ROOT = argv[formatsIndex + 1]
  }
  const releasesIndex = argv.indexOf('--persistence-releases-root')
  if (releasesIndex !== -1 && argv[releasesIndex + 1] !== undefined) {
    process.env.PERSISTENCE_RELEASES_ROOT = argv[releasesIndex + 1]
  }
  const statusIndex = argv.indexOf('--session-format-status')
  if (statusIndex !== -1 && argv[statusIndex + 1] !== undefined) {
    process.env.SESSION_FORMAT_STATUS = argv[statusIndex + 1]
  }
  const promptIndex = argv.indexOf('--translation-prompt')
  if (promptIndex !== -1 && argv[promptIndex + 1] !== undefined) {
    process.env.TRANSLATION_PROMPT = argv[promptIndex + 1]
  }
  const installerIndex = argv.indexOf('--installer-locale-root')
  if (installerIndex !== -1 && argv[installerIndex + 1] !== undefined) {
    process.env.INSTALLER_LOCALE_ROOT = argv[installerIndex + 1]
  }
  const approvalIndex = argv.indexOf('--approval-policy')
  if (approvalIndex !== -1 && argv[approvalIndex + 1] !== undefined) {
    process.env.APPROVAL_POLICY = argv[approvalIndex + 1]
  }
  const issueRootIndex = argv.indexOf('--issue-root')
  if (issueRootIndex !== -1 && argv[issueRootIndex + 1] !== undefined) {
    process.env.ISSUE_ROOT = argv[issueRootIndex + 1]
  }
  const issueConfigIndex = argv.indexOf('--issue-config')
  if (issueConfigIndex !== -1 && argv[issueConfigIndex + 1] !== undefined) {
    process.env.ISSUE_CONFIG = argv[issueConfigIndex + 1]
  }
  const staleIndex = argv.indexOf('--stale-policy')
  if (staleIndex !== -1 && argv[staleIndex + 1] !== undefined) {
    process.env.STALE_POLICY = argv[staleIndex + 1]
  }
  const releaseIndex = argv.indexOf('--release-config')
  if (releaseIndex !== -1 && argv[releaseIndex + 1] !== undefined) {
    process.env.RELEASE_CONFIG = argv[releaseIndex + 1]
  }
  const webIndex = argv.indexOf('--web-snapshot-root')
  if (webIndex !== -1 && argv[webIndex + 1] !== undefined) {
    process.env.WEB_SNAPSHOT_ROOT = argv[webIndex + 1]
  }
  if (mode === undefined) {
    console.error('usage: run-gates.ts <doc-quick|doc-sync|hygiene|packages> [--packages-root <dir>]')
    process.exit(1)
  }
  process.exit(await runAggregate(mode))
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  void main(process.argv.slice(2)).catch(error => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
