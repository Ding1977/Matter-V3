import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { root as repoRoot } from './lib/repo-files.ts'
import { tscArgs } from './lib/tsc.ts'

/** Discover `tsconfig.test.json` files under `packages/<group>/<pkg>/`. */
export function discoverPackageTestConfigs(
  workspaceRoot = repoRoot,
  groups?: readonly string[],
): string[] {
  const packagesDir = join(workspaceRoot, 'packages')
  if (!existsSync(packagesDir)) return []
  const groupSet = groups !== undefined && groups.length > 0 ? new Set(groups) : undefined
  const configs: string[] = []
  for (const group of readdirSync(packagesDir).sort()) {
    if (groupSet !== undefined && !groupSet.has(group)) continue
    const groupPath = join(packagesDir, group)
    if (!statSync(groupPath).isDirectory()) continue
    for (const pkg of readdirSync(groupPath).sort()) {
      const pkgPath = join(groupPath, pkg)
      if (!statSync(pkgPath).isDirectory()) continue
      const config = join('packages', group, pkg, 'tsconfig.test.json')
      if (existsSync(join(workspaceRoot, config))) configs.push(config)
    }
  }
  return configs.sort()
}

/** Parse repeated `--group <name>` arguments from CLI argv. */
export function parseGroups(argv: readonly string[]): string[] {
  const groups: string[] = []
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] !== '--group') continue
    const next = argv[index + 1]
    if (next === undefined || next.startsWith('--')) {
      throw new Error('typecheck-packages: --group requires a group directory name')
    }
    groups.push(next)
    index += 1
  }
  return groups
}

/** Run TypeScript `--noEmit` across every matched package test config. */
export function run(argv: readonly string[] = process.argv.slice(2)): void {
  const groups = parseGroups(argv)
  const configs = discoverPackageTestConfigs(repoRoot, groups)
  if (configs.length === 0) {
    const scope = groups.length === 0 ? 'packages/*/*' : groups.map(group => `packages/${group}/*`).join(', ')
    throw new Error(`typecheck-packages: no tsconfig.test.json found under ${scope}`)
  }
  for (const config of configs) {
    console.log(`typecheck-packages: ${config}`)
    const [bin, ...args] = tscArgs(['-p', config, '--noEmit'])
    execFileSync(bin, args, { cwd: repoRoot, stdio: 'inherit' })
  }
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    run()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}
