/**
 * Git-install build for a Matter client bundle package.
 *
 * pnpm checks a Git dependency out of the repository and runs prepare from the
 * package directory. The bundle build needs the repository toolchain and the
 * workspace packages it bundles, so install the repository dependency graph
 * and build this package's dependency closure before pnpm packs the package.
 */

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Build one client bundle package from its repository checkout.
 * @param importer - import.meta.url of the package's prepare wrapper.
 */
export function prepareClientBundle(importer) {
  const packageDir = resolve(dirname(fileURLToPath(importer)), '..')
  const repoRoot = resolve(packageDir, '../../../..')
  const { name } = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'))
  const pnpm = process.env.npm_execpath
  const run = (args) => {
    const options = { cwd: repoRoot, stdio: 'inherit' }
    if (pnpm === undefined) execFileSync('pnpm', args, options)
    else execFileSync(process.execPath, [pnpm, ...args], options)
  }
  run(['install', '--ignore-scripts', '--frozen-lockfile'])
  run(['--filter', `${name}...`, 'build'])
}
