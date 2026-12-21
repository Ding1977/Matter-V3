import { execFileSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = resolve(pluginRoot, '../..')

// The plugin is outside the root workspace. Its repository-only devDependencies
// are links, so install the repository to give those packages their own
// dependencies before building the plugin.
execFileSync('pnpm', ['install', '--ignore-scripts', '--frozen-lockfile'], { cwd: repoRoot, stdio: 'inherit' })
execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: pluginRoot, stdio: 'inherit' })
