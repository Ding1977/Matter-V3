import { pathToFileURL } from 'node:url'

/** Whether the module was started directly rather than imported by a test. */
export function isMain(metaUrl: string): boolean {
  const entry = process.argv[1]
  if (entry === undefined) return false
  return pathToFileURL(entry).href === metaUrl
}

/** Print a violation list and set the exit code. */
export function report(gate: string, violations: string[]): never {
  if (violations.length === 0) {
    console.log(`${gate}: ok`)
    process.exit(0)
  }
  for (const violation of violations) console.error(`${gate}: ${violation}`)
  console.error(`${gate}: ${violations.length} violation(s)`)
  process.exit(1)
}
