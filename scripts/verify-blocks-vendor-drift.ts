import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { root } from './lib/repo-files.ts'

const GATE = 'verify-blocks-vendor-drift'

/** Block engine modules the mail plugin vendors. */
const UPSTREAM = 'packages/storage/blocks/src'
const VENDOR = 'plugins/dsh-mail/src/vendor/blocks'

/** Upstream modules the mail plugin intentionally leaves out. */
const NOT_VENDORED = new Set(['compat.ts', 'markdown-references.ts', 'parse-md.ts', 'references.ts'])

/** Modules whose vendored copy is a deliberate subset; every other copy must match byte for byte. */
const SUBSET_MODULES = new Set(['index.ts'])

/** Module name to file contents for one side of the comparison. */
export type ModuleSet = ReadonlyMap<string, string>

/**
 * Compare the vendored block engine against the upstream package.
 * @param upstream - upstream module contents keyed by file name.
 * @param vendor - vendored module contents keyed by file name.
 * @returns violations; empty when the vendor is an exact subset copy.
 */
export function checkVendorDrift(upstream: ModuleSet, vendor: ModuleSet): string[] {
  const errors: string[] = []
  if (upstream.size === 0) errors.push(`${UPSTREAM}: no modules found`)
  if (vendor.size === 0) errors.push(`${VENDOR}: no modules found`)
  if (errors.length > 0) return errors

  for (const name of upstream.keys()) {
    if (vendor.has(name) || NOT_VENDORED.has(name)) continue
    errors.push(`${VENDOR}/${name}: upstream module is neither vendored nor listed as intentionally absent`)
  }
  for (const name of vendor.keys()) {
    if (!upstream.has(name)) errors.push(`${VENDOR}/${name}: vendored module has no upstream counterpart`)
  }

  for (const [name, upstreamText] of upstream) {
    const vendoredText = vendor.get(name)
    if (vendoredText === undefined) continue
    if (SUBSET_MODULES.has(name)) {
      errors.push(...checkSubset(name, vendoredText, vendor))
      continue
    }
    if (vendoredText !== upstreamText) {
      errors.push(`${VENDOR}/${name}: content drifted from ${UPSTREAM}/${name}`)
    }
  }
  return errors
}

/**
 * Check that a deliberately reduced module only re-exports modules the vendor actually has.
 * @param name - module file name.
 * @param text - vendored module contents.
 * @param vendor - vendored module contents keyed by file name.
 * @returns violations.
 */
function checkSubset(name: string, text: string, vendor: ModuleSet): string[] {
  const errors: string[] = []
  for (const target of reexportTargets(text)) {
    if (NOT_VENDORED.has(target)) {
      errors.push(`${VENDOR}/${name}: re-exports ${target}, which the vendor intentionally omits`)
      continue
    }
    if (!vendor.has(target)) {
      errors.push(`${VENDOR}/${name}: re-exports ${target}, which the vendor does not contain`)
    }
  }
  return errors
}

/**
 * Collect relative module specifiers a module re-exports or imports from its own directory.
 * @param text - module contents.
 * @returns referenced file names.
 */
function reexportTargets(text: string): readonly string[] {
  const targets = new Set<string>()
  for (const match of text.matchAll(/from\s+"\.\/([^"]+)"/g)) {
    const target = match[1]
    if (target !== undefined) targets.add(target)
  }
  return [...targets]
}

/**
 * Read every TypeScript module in one directory.
 * @param directory - repository-relative directory.
 * @returns module contents keyed by file name, or `undefined` when the directory is missing.
 */
function readModules(directory: string): ModuleSet | undefined {
  const absolute = join(root, directory)
  if (!existsSync(absolute)) return undefined
  const modules = new Map<string, string>()
  for (const entry of readdirSync(absolute)) {
    if (!entry.endsWith('.ts') || entry.endsWith('.d.ts')) continue
    modules.set(entry, readFileSync(join(absolute, entry), 'utf8'))
  }
  return modules
}

/** Run the gate. */
export function run(): never {
  const upstream = readModules(UPSTREAM) ?? new Map<string, string>()
  const vendor = readModules(VENDOR) ?? new Map<string, string>()
  return report(GATE, checkVendorDrift(upstream, vendor))
}

if (isMain(import.meta.url)) run()
