import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { loadCorpus } from './lib/package-gates.ts'
import type { PackageInfo } from './lib/packages.ts'

const GATE = 'verify-client-packages'

/** Whether a package contains client sources. */
export function hasClientSources(pkg: PackageInfo): boolean {
  const dir = join(pkg.dir, 'src', 'client')
  if (!existsSync(dir)) return false
  const visit = (current: string): boolean => {
    for (const entry of readdirSync(current)) {
      const path = join(current, entry)
      if (statSync(path).isDirectory()) {
        if (visit(path)) return true
      } else if (/\.(?:ts|tsx)$/.test(entry)) {
        return true
      }
    }
    return false
  }
  return visit(dir)
}

/** Validate one client package's declared entry. */
export function checkClientPackage(pkg: PackageInfo, exists: (path: string) => boolean = existsSync): string[] {
  const errors: string[] = []
  const client = pkg.manifest.dsh?.client
  if (client === undefined || typeof client.entry !== 'string') {
    return [`${pkg.rel}: client package needs dsh.client.entry`]
  }
  if (pkg.manifest.type !== 'module') errors.push(`${pkg.rel}: client package must be type "module"`)
  if (!client.entry.startsWith('./') || client.entry.includes('..')) {
    errors.push(`${pkg.rel}: dsh.client.entry must stay inside the package`)
  } else if (!client.entry.includes('/src/client/')) {
    errors.push(`${pkg.rel}: dsh.client.entry must point into src/client/`)
  } else if (!exists(join(pkg.dir, client.entry))) {
    errors.push(`${pkg.rel}: dsh.client.entry ${client.entry} does not exist`)
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  const { packages } = loadCorpus(GATE)
  const clients = packages.filter(hasClientSources)
  if (clients.length === 0) {
    console.error(`${GATE}: no client packages found; client-packages lane skipped`)
    process.exit(2)
  }
  return report(GATE, clients.flatMap(pkg => checkClientPackage(pkg)))
}

if (isMain(import.meta.url)) run()
