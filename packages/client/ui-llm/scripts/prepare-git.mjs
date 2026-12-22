import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { prepareClientBundle } from '../../../../scripts/prepare-client-bundle.mjs'

prepareClientBundle(import.meta.url)

// The packed bundle carries its Models admin service and the workspace code
// it uses; the repository keeps the same import as a workspace dependency.
const root = dirname(dirname(fileURLToPath(import.meta.url)))
const entry = join(root, 'lib/models-admin.js')
const result = await build({
  entryPoints: [entry],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  write: false,
  logLevel: 'warning',
})
writeFileSync(entry, result.outputFiles[0].text)
