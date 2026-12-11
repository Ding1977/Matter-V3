import { existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { spawnSync } from 'node:child_process'
import { isMain, report } from './lib/cli.ts'
import { root } from './lib/repo-files.ts'

const GATE = 'verify-build-web'
const WEB_ROOT = process.env.WEB_ROOT ?? 'apps/web'
const OUT = process.env.WEB_OUT ?? 'dist/web'
const MARKER = 'dsh-web'

/** Bundles referenced from the generated index page. */
export function entryAssets(html: string): string[] {
  return [...new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"]+\.js)"/g)].map(match => match[1]))]
}

/** Validate the emitted site: entry bundle, non-empty assets, marker, no absolute paths. */
export function checkWebBuild(index: string, assets: Map<string, string>, marker = MARKER): string[] {
  const errors: string[] = []
  const entries = entryAssets(index)
  if (entries.length === 0) errors.push('index.html does not reference an entry bundle')
  for (const entry of entries) {
    const key = entry.replace(/^\//, '')
    const content = assets.get(key)
    if (content === undefined) {
      errors.push(`${entry}: referenced bundle was not emitted`)
    } else if (content.trim() === '') {
      errors.push(`${entry}: emitted bundle is empty`)
    }
  }
  if (/file:\/\/|\/Users\/|\/home\//.test(index)) errors.push('index.html leaks an absolute filesystem path')
  if (![...assets.values()].some(content => content.includes(marker))) {
    errors.push(`no emitted bundle contains the ${marker} marker; the app did not compile`)
  }
  return errors
}

/** Read every emitted file under the web output directory. */
function readAssets(outRoot: string): Map<string, string> {
  const assets = new Map<string, string>()
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry)
      if (statSync(path).isDirectory()) walk(path)
      else assets.set(relative(outRoot, path).split(sep).join('/'), readFileSync(path, 'utf8'))
    }
  }
  if (existsSync(outRoot)) walk(outRoot)
  return assets
}

/** Run the gate. */
export function run(): never {
  const webDir = join(root, WEB_ROOT)
  const index = join(webDir, 'index.html')
  const vite = join(root, 'node_modules', 'vite', 'bin', 'vite.js')
  if (!existsSync(index)) {
    console.error(`${GATE}: ${WEB_ROOT}/index.html absent; web build lane skipped`)
    process.exit(2)
  }
  if (!existsSync(vite)) {
    console.error(`${GATE}: vite is not installed; web build lane skipped`)
    process.exit(2)
  }
  const outRoot = join(root, OUT)
  rmSync(outRoot, { recursive: true, force: true })
  const result = spawnSync(process.execPath, [vite, 'build', '--config', join(WEB_ROOT, 'vite.config.ts')], {
    cwd: root,
    encoding: 'utf8',
  })
  if (result.status !== 0) {
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
    return report(GATE, ['web build failed', ...output.trim().split('\n').slice(-20)])
  }
  const emitted = readAssets(outRoot)
  const html = emitted.get('index.html')
  if (html === undefined) return report(GATE, [`${OUT}/index.html was not emitted`])
  return report(GATE, checkWebBuild(html, emitted))
}

if (isMain(import.meta.url)) run()
