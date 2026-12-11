import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { root } from './lib/repo-files.ts'
import type { PackageManifest } from './lib/packages.ts'

const GATE = 'verify-workspace-config'

/** Validate the root workspace manifest. */
export function checkWorkspaceConfig(manifest: PackageManifest): string[] {
  const errors: string[] = []
  if (manifest.private !== true) errors.push('root package must be private')
  if (typeof manifest.packageManager !== 'string'
    || !/^pnpm@\d+\.\d+\.\d+$/.test(manifest.packageManager)) {
    errors.push('packageManager must be pnpm@<semver>')
  }
  if (typeof manifest.engines?.node !== 'string' || manifest.engines.node.trim() === '') {
    errors.push('engines.node must be set')
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  const path = join(root, 'package.json')
  if (!existsSync(path)) {
    console.error(`${GATE}: root package.json absent; workspace config lane skipped`)
    process.exit(2)
  }
  return report(GATE, checkWorkspaceConfig(JSON.parse(readFileSync(path, 'utf8')) as PackageManifest))
}

if (isMain(import.meta.url)) run()
