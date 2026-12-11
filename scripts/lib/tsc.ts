import { join } from 'node:path'
import { root } from './repo-files.ts'

/** Path to the single TypeScript compiler entry. */
export function tscBin(): string {
  return join(root, 'node_modules', 'typescript', 'bin', 'tsc')
}

/** Node argv for one compiler invocation. */
export function tscArgs(args: string[]): string[] {
  return [process.execPath, tscBin(), ...args]
}
