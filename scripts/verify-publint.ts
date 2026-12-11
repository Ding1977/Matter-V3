import { publint } from 'publint'
import { formatMessage } from 'publint/utils'
import { isMain, report } from './lib/cli.ts'
import { loadCorpus } from './lib/package-gates.ts'

const GATE = 'verify-publint'

/** Keep the actionable lines of a failed publint run. */
export function summarizePublint(output: string, status: number | null): string[] {
  if (status === 0) return []
  return output.split(/\r?\n/).filter(line => /error|warn|suggestion/i.test(line)).slice(0, 10)
}

/** Run publint against every publishable fixture or workspace package. */
export async function run(): Promise<void> {
  const { packages } = loadCorpus(GATE)
  const violations: string[] = []
  for (const pkg of packages) {
    if (pkg.manifest.private === true) continue
    const result = await publint({ pkgDir: pkg.dir, pack: false, level: 'error' })
    for (const message of result.messages) {
      if (message.type !== 'error') continue
      const text = formatMessage(message, result.pkg, { color: false }) ?? message.code
      violations.push(`${pkg.rel}: ${text}`)
    }
  }
  report(GATE, violations)
}

if (isMain(import.meta.url)) void run()
