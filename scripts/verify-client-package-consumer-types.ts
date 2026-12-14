import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { tscArgs } from './lib/tsc.ts'
import { loadCorpus } from './lib/package-gates.ts'
import { root } from './lib/repo-files.ts'

const GATE = 'verify-client-package-consumer-types'
const CACHE = join(root, 'node_modules', '.cache', 'client-consumer')

/** Declaration that lets the consumer resolve CSS Module imports from the client entry. */
export const CSS_MODULE_SHIM = `declare module '*.module.css' {
  const classes: Readonly<Record<string, string>>
  export default classes
}
`

/** Source for a generated consumer of one client package. */
export function consumerSource(name: string): string {
  return `import type * as packageTypes from '${name}'\n\nexport type ConsumerCheck = typeof packageTypes\n`
}

/** Build a NodeNext tsconfig that maps the package to its client entry. */
export function buildConsumerTsconfig(
  name: string,
  entry: string,
  consumer: string,
  shim: string = 'css-module-shim.d.ts',
): Record<string, unknown> {
  return {
    compilerOptions: {
      target: 'ES2022',
      module: 'NodeNext',
      moduleResolution: 'NodeNext',
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      allowImportingTsExtensions: true,
      // Client packages may ship `.tsx`: the consumer resolves the client entry and its
      // imports, so JSX must be enabled here even though the consumer itself has none.
      jsx: 'react-jsx',
      paths: { [name]: [entry] },
    },
    files: [consumer, shim],
  }
}

/** Run the gate. */
export function run(): never {
  const { packages } = loadCorpus(GATE)
  const clients = packages.filter(pkg => typeof pkg.manifest.dsh?.client?.entry === 'string')
  if (clients.length === 0) {
    console.error(`${GATE}: no client packages found; consumer types lane skipped`)
    process.exit(2)
  }
  mkdirSync(CACHE, { recursive: true })
  const violations: string[] = []
  for (const pkg of clients) {
    const name = pkg.manifest.name ?? ''
    const entry = join(pkg.dir, pkg.manifest.dsh?.client?.entry ?? '')
    const fixtureConsumer = join(pkg.dir, 'consumer', 'consumer.ts')
    const consumer = existsSync(fixtureConsumer) ? fixtureConsumer : join(CACHE, `${pkg.rel.replace(/\//g, '-')}.ts`)
    if (!existsSync(fixtureConsumer)) writeFileSync(consumer, consumerSource(name))
    const shim = join(CACHE, 'css-module-shim.d.ts')
    if (!existsSync(shim)) writeFileSync(shim, CSS_MODULE_SHIM)
    const config = join(CACHE, `${pkg.rel.replace(/\//g, '-')}.json`)
    writeFileSync(config, JSON.stringify(buildConsumerTsconfig(name, entry, consumer, shim), null, 2))
    try {
      const command = tscArgs(['-p', config])
      execFileSync(command[0], command.slice(1), { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      const failure = error as { stdout?: string; stderr?: string }
      violations.push(`${pkg.rel}: consumer typecheck failed\n${(failure.stdout ?? '')}${failure.stderr ?? ''}`.trim())
    }
  }
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
