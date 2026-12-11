import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import ts from 'typescript'
import { isMain, report } from './lib/cli.ts'
import { loadCorpus } from './lib/package-gates.ts'
import type { PackageInfo } from './lib/packages.ts'

const GATE = 'verify-tsconfig-paths'

/** Validate one package's `paths` and relative `extends`. */
export function checkTsconfig(
  pkg: PackageInfo,
  read: (path: string) => string | null = path => {
    try {
      return readFileSync(path, 'utf8')
    } catch {
      return null
    }
  },
  exists: (path: string) => boolean = existsSync,
): string[] {
  const configPath = join(pkg.dir, 'tsconfig.json')
  const text = read(configPath)
  if (text === null) return []
  const parsed = ts.parseConfigFileTextToJson(configPath, text)
  if (parsed.error !== undefined) return [`tsconfig.json does not parse: ${parsed.error.messageText}`]
  const config = parsed.config as { extends?: unknown; compilerOptions?: { paths?: Record<string, string[]> } }
  const errors: string[] = []

  if (typeof config.extends === 'string' && config.extends.startsWith('.')) {
    const target = resolve(dirname(configPath), config.extends)
    if (!exists(target) && !exists(`${target}.json`)) errors.push(`extends ${config.extends} does not resolve`)
  }

  for (const [alias, targets] of Object.entries(config.compilerOptions?.paths ?? {})) {
    for (const target of targets) {
      if (!target.startsWith('./') || target.includes('..')) {
        errors.push(`path ${alias} target ${target} must stay inside the package`)
        continue
      }
      const glob = target.includes('*')
      const base = glob ? target.split('*')[0] : target
      if (!exists(resolve(pkg.dir, base))) errors.push(`path ${alias} target ${target} does not exist`)
    }
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  const { packages } = loadCorpus(GATE)
  const violations = packages.flatMap(pkg =>
    checkTsconfig(pkg).map(error => `${pkg.rel}/tsconfig.json: ${error}`))
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
