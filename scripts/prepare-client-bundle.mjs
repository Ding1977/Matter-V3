/**
 * Git-install build for a Matter client bundle package.
 *
 * pnpm checks a Git dependency out of the repository and runs prepack from
 * the package directory. The bundle build needs the repository toolchain and
 * the workspace packages it bundles, so install the repository dependency
 * graph and build this package's dependency closure before pnpm packs it.
 */

import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, normalize, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'

/**
 * Build one client bundle package from its repository checkout.
 * @param importer - import.meta.url of the package's prepack wrapper.
 */
export function prepareClientBundle(importer) {
  const packageDir = resolve(dirname(fileURLToPath(importer)), '..')
  const repoRoot = resolve(packageDir, '../../..')
  const pnpm = process.env.npm_execpath
  const run = (args) => {
    const options = { cwd: repoRoot, stdio: 'inherit' }
    if (pnpm === undefined) execFileSync('pnpm', args, options)
    else execFileSync(process.execPath, [pnpm, ...args], options)
  }
  run(['install', '--ignore-scripts', '--frozen-lockfile'])

  // The packages this bundle imports sit in devDependencies, so resolve the
  // build closure from the lockfile links instead of expecting `...` to see them.
  const lock = parse(readFileSync(join(repoRoot, 'pnpm-lock.yaml'), 'utf8'))
  const importers = lock.importers ?? {}
  const directoryByName = new Map()
  for (const directory of Object.keys(importers)) {
    if (directory === '.') continue
    const name = JSON.parse(readFileSync(join(repoRoot, directory, 'package.json'), 'utf8')).name
    directoryByName.set(name, directory)
  }
  const links = new Map()
  for (const [directory, entry] of Object.entries(importers)) {
    if (directory === '.') continue
    const targets = new Set()
    for (const group of ['dependencies', 'devDependencies', 'optionalDependencies']) {
      for (const [name, record] of Object.entries(entry[group] ?? {})) {
        const specifier = record.specifier ?? record.version
        if (typeof specifier !== 'string') continue
        if (specifier.startsWith('link:')) {
          targets.add(relative('.', normalize(join(directory, specifier.slice(5)))))
        } else if (specifier.startsWith('workspace:') && directoryByName.has(name)) {
          targets.add(directoryByName.get(name))
        }
      }
    }
    links.set(directory, targets)
  }
  const start = relative(repoRoot, packageDir).split('\\').join('/')
  const closure = new Set()
  const queue = [start]
  while (queue.length > 0) {
    const directory = queue.pop()
    if (closure.has(directory)) continue
    closure.add(directory)
    for (const target of links.get(directory) ?? []) {
      const normalized = target.split('\\').join('/')
      if (importers[normalized] !== undefined) queue.push(normalized)
    }
  }
  // Build dependencies before their dependents; a filtered recursive run does
  // not sort the selected packages.
  const remaining = new Set(closure)
  while (remaining.size > 0) {
    const ready = [...remaining].filter(directory =>
      [...(links.get(directory) ?? [])].every(target => !remaining.has(target)))
    const batch = ready.length > 0 ? ready : [...remaining]
    for (const directory of batch) {
      const name = JSON.parse(readFileSync(join(repoRoot, directory, 'package.json'), 'utf8')).name
      run(['--filter', name, 'build'])
      remaining.delete(directory)
    }
  }

  // The packaged bundle is self-contained: its host entry has no workspace
  // imports and the client bundle inlines them. Drop the checkout-only
  // workspace ranges from the packed manifest so pnpm does not try to resolve
  // them from the registry when installing the packed package.
  const packed = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'))
  for (const group of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    for (const [name, range] of Object.entries(packed[group] ?? {})) {
      if (typeof range === 'string' && (range.startsWith('workspace:') || range.startsWith('link:'))) {
        delete packed[group][name]
      }
    }
  }
  writeFileSync(join(packageDir, 'package.json'), `${JSON.stringify(packed, null, 2)}\n`)
}
