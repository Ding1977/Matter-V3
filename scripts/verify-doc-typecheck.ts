import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMain } from './lib/cli.ts'
import { tscArgs } from './lib/tsc.ts'
import { root, uniqueRepoFiles } from './lib/repo-files.ts'

const GATE = 'verify-doc-typecheck'
const PATTERNS = ['docs/**/*.md', 'AGENTS.md', '.agents/notes/**/*.md']
const CACHE = join(root, 'node_modules', '.cache', 'doc-typecheck')

/** Extract compilable TypeScript fences with their starting line. */
export function extractTsFences(text: string): { line: number; code: string }[] {
  const lines = text.split(/\r?\n/)
  const fences: { line: number; code: string }[] = []
  let info: string | null = null
  let start = -1
  let code: string[] = []
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const open = /^```(.*)$/.exec(line)
    if (info === null && open !== null) {
      const tags = open[1].trim().split(/\s+/)
      if (tags[0] === 'ts' && !tags.some(tag => ['ignore-check', 'type-equiv', 'public-api'].includes(tag))) {
        info = open[1]
        start = index + 2
        code = []
      }
      continue
    }
    if (info !== null && /^```\s*$/.test(line)) {
      fences.push({ line: start, code: code.join('\n') })
      info = null
      start = -1
      code = []
      continue
    }
    if (info !== null) code.push(line)
  }
  return fences
}

/** Run the gate. */
export function run(): never {
  const files = uniqueRepoFiles(PATTERNS)
  if (files.length === 0) {
    console.error(`${GATE}: no documentation found`)
    process.exit(1)
  }
  const fences = files.flatMap(file =>
    extractTsFences(readFileSync(join(root, file), 'utf8')).map(fence => ({ file, ...fence })))
  if (fences.length === 0) {
    console.log(`${GATE}: 0 compilable TypeScript fences`)
    process.exit(0)
  }

  rmSync(CACHE, { recursive: true, force: true })
  mkdirSync(CACHE, { recursive: true })
  const mapping: string[] = []
  for (const [index, fence] of fences.entries()) {
    const name = `fence-${index}.ts`
    writeFileSync(join(CACHE, name), `${fence.code}\n`)
    mapping.push(`fence-${index}.ts -> ${fence.file}:${fence.line}`)
  }
  writeFileSync(join(CACHE, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      target: 'ES2022',
      module: 'NodeNext',
      moduleResolution: 'NodeNext',
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      types: ['node'],
    },
    include: ['fence-*.ts'],
  }, null, 2))

  try {
    const command = tscArgs(['-p', join(CACHE, 'tsconfig.json')])
    execFileSync(command[0], command.slice(1), {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string }
    const output = `${failure.stdout ?? ''}${failure.stderr ?? ''}`.trim()
    console.error(`${GATE}: TypeScript fences do not compile`)
    console.error(output)
    console.error(`mapping:\n${mapping.map(line => `  ${line}`).join('\n')}`)
    process.exit(1)
  }
  console.log(`${GATE}: ${fences.length} TypeScript fence(s) compile`)
  process.exit(0)
}

if (isMain(import.meta.url)) run()
