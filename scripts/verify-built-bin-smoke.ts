import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { isMain, report } from './lib/cli.ts'
import { root } from './lib/repo-files.ts'

const GATE = 'verify-built-bin-smoke'
const ENTRY = 'bin/demo.mjs'
const EXPECTED = 'expected.txt'

/** Compare one built artifact's stdout with its expectation. */
export function compareBuiltOutput(expected: string, actual: string): string[] {
  const normalize = (text: string): string => text.replace(/\r\n/g, '\n').replace(/\s+$/, '')
  if (normalize(expected) === normalize(actual)) return []
  return ['built artifact output differs from expected.txt']
}

/** Run the gate. */
export function run(): never {
  const builtRoot = process.env.BUILT_BIN_ROOT ?? 'dist'
  const entry = join(root, builtRoot, ENTRY)
  const expected = join(root, builtRoot, EXPECTED)
  if (!existsSync(entry) || !existsSync(expected)) {
    console.error(`${GATE}: ${builtRoot}/${ENTRY} absent; built-bin smoke skipped`)
    process.exit(2)
  }
  const result = spawnSync(process.execPath, [entry], { cwd: root, encoding: 'utf8' })
  if (result.status !== 0) {
    console.error(`${GATE}: built artifact failed`)
    process.stderr.write(`${result.stdout ?? ''}${result.stderr ?? ''}`)
    process.exit(1)
  }
  return report(GATE, compareBuiltOutput(readFileSync(expected, 'utf8'), result.stdout ?? ''))
}

if (isMain(import.meta.url)) run()
