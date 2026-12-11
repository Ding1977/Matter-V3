import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { isMain, report } from './lib/cli.ts'
import { root } from './lib/repo-files.ts'

const GATE = 'verify-native-system'
const SOURCE = process.env.NATIVE_SOURCE ?? 'native/src/hello.c'
const OUT = process.env.NATIVE_OUT ?? 'dist/native'
const MARKER = 'dsh-native:ok'

/** Recognized executable formats, judged by magic bytes. */
export function binaryFormat(head: Uint8Array): 'elf' | 'macho' | 'pe' | null {
  const byte = (index: number): number => head[index] ?? -1
  if (byte(0) === 0x7f && byte(1) === 0x45 && byte(2) === 0x4c && byte(3) === 0x46) return 'elf'
  if (byte(0) === 0xcf && byte(1) === 0xfa && byte(2) === 0xed && byte(3) === 0xfe) return 'macho'
  if (byte(0) === 0xce && byte(1) === 0xfa && byte(2) === 0xed && byte(3) === 0xfe) return 'macho'
  if (byte(0) === 0xca && byte(1) === 0xfe && byte(2) === 0xba && byte(3) === 0xbe) return 'macho'
  if (byte(0) === 0x4d && byte(1) === 0x5a) return 'pe'
  return null
}

/** The compiled program must print the expected marker. */
export function checkNativeRun(stdout: string, marker = MARKER): string[] {
  if (!stdout.includes(marker)) return [`native binary printed ${JSON.stringify(stdout.trim())}; expected ${marker}`]
  return []
}

/** First installed C compiler, or null. */
function resolveCompiler(): string | null {
  const candidates = process.env.CC !== undefined ? [process.env.CC] : ['cc', 'clang', 'gcc']
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ['--version'], { encoding: 'utf8' })
    if (probe.status === 0) return candidate
  }
  return null
}

/** Run the gate. */
export function run(): never {
  const source = join(root, SOURCE)
  if (!existsSync(source)) {
    console.error(`${GATE}: ${SOURCE} absent; native lane skipped`)
    process.exit(2)
  }
  const compiler = resolveCompiler()
  if (compiler === null) {
    console.error(`${GATE}: no C compiler (cc/clang/gcc) available; native lane skipped`)
    process.exit(2)
  }
  const outDir = join(root, OUT)
  mkdirSync(outDir, { recursive: true })
  const binary = join(outDir, process.platform === 'win32' ? 'hello.exe' : 'hello')
  const compile = spawnSync(compiler, ['-O2', '-o', binary, source], { cwd: root, encoding: 'utf8' })
  if (compile.status !== 0) {
    const output = `${compile.stdout ?? ''}${compile.stderr ?? ''}`
    return report(GATE, ['native compile failed', ...output.trim().split('\n').slice(-20)])
  }
  if (!existsSync(binary) || statSync(binary).size === 0) {
    return report(GATE, [`compiler produced no binary at ${OUT}`])
  }
  const head = readFileSync(binary).subarray(0, 4)
  const format = binaryFormat(head)
  if (format === null) return report(GATE, ['compiled artifact has no recognized executable magic'])
  const run = spawnSync(binary, [], { cwd: root, encoding: 'utf8' })
  if (run.status !== 0) {
    return report(GATE, [`native binary exited with ${String(run.status)}`])
  }
  return report(GATE, checkNativeRun(run.stdout ?? ''))
}

if (isMain(import.meta.url)) run()
