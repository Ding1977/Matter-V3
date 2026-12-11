import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const tsc = join('node_modules', 'typescript', 'bin', 'tsc')
const roots = ['packages/llm', 'packages/api', 'packages/client', 'packages/test-support']
const configs = []
for (const root of roots) {
  if (!existsSync(root)) continue
  for (const entry of readdirSync(root)) {
    const config = join(root, entry, 'tsconfig.test.json')
    if (existsSync(config)) configs.push(config)
  }
}
if (configs.length === 0) {
  console.error('typecheck-llm: no package test configs found')
  process.exit(1)
}
for (const config of configs.sort()) {
  console.log(`typecheck-llm: ${config}`)
  execFileSync(process.execPath, [tsc, '-p', config, '--noEmit'], { stdio: 'inherit' })
}
