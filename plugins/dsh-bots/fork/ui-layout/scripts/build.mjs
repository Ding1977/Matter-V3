/**
 * Build the `@matter/ui-layout-two-column` client fork bundle.
 *
 * Emits `lib/index.js` (inert host entry) and `lib/client.js`: the
 * `window.__ModuleLoader__.load` bundle with `meta().stylesheets` carrying the
 * scoped CSS Modules text. Class names get a six-character prefix per
 * stylesheet (same shape as the official rc.1 bundle). The ModuleLoader id is
 * the official package id `@deepseek-ai/dsh-client-ui-layout`: the bundle patch
 * disables the official row and inserts this fork under a new cordis row id,
 * so `window.__DSH_BOOT__` carries one graph row for that package id and every
 * existing `ctx.layout` consumer resolves without changes.
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const forkRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const p = (...parts) => join(forkRoot, ...parts)
const ID = '@deepseek-ai/dsh-client-ui-layout'

await rm(p('lib'), { recursive: true, force: true })

/** Six-character class scope per package-relative stylesheet path. */
function scopeOf(path) {
  const digest = createHash('sha1').update(path).digest()
  const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'
  let value = ''
  for (let index = 0; index < 6; index += 1) value += alphabet[digest[index] % alphabet.length]
  return value[0].toUpperCase() + value.slice(1)
}

/** Unwrap CSS Modules `:global(...)` (balanced parens) into the raw selector. */
function unwrapGlobals(css) {
  let out = ''
  let index = 0
  while (index < css.length) {
    const start = css.indexOf(':global(', index)
    if (start === -1) { out += css.slice(index); break }
    out += css.slice(index, start)
    let depth = 1
    let cursor = start + ':global('.length
    while (cursor < css.length && depth > 0) {
      if (css[cursor] === '(') depth += 1
      else if (css[cursor] === ')') depth -= 1
      cursor += 1
    }
    out += css.slice(start + ':global('.length, cursor - 1)
    index = cursor
  }
  return out
}

/** Scope `.class` selectors and collect the export map. */
function scopeCss(source, scope) {
  const mapping = new Map()
  // Mark every module class before emitting: compound selectors like `.root.collapsed`
  // are two local classes, so the second must resolve to the first's scoped name.
  const locals = new Set()
  const stripped = unwrapGlobals(source.replace(/\/\*[\s\S]*?\*\//g, ''))
  for (const match of stripped.matchAll(/\.([A-Za-z_][\w-]*)/g)) locals.add(match[1])
  for (const local of locals) mapping.set(local, `${scope}_${local}`)
  const css = stripped
    .replace(/\.([A-Za-z_][\w-]*)/g, (_match, local) => `.${mapping.get(local) ?? `${scope}_${local}`}`)
    .replace(/\n{3,}/g, '\n\n')
  return { css, exports: Object.fromEntries(mapping) }
}

const stylesheets = new Map()
const cssModulesPlugin = {
  name: 'dsh-bots-css-modules',
  setup(context) {
    context.onResolve({ filter: /\.module\.css$/ }, args => ({
      path: args.path,
      namespace: 'dsh-css-module',
      pluginData: { resolveDir: args.resolveDir },
    }))
    context.onLoad({ filter: /.*/, namespace: 'dsh-css-module' }, async (args) => {
      const full = join(args.pluginData.resolveDir, args.path)
      const key = relative(forkRoot, full).split(sep).join('/')
      const { css, exports } = scopeCss(await readFile(full, 'utf8'), scopeOf(key))
      stylesheets.set(key, css)
      return { contents: `export default ${JSON.stringify(exports)};`, loader: 'js' }
    })
  },
}

const shared = new Set(['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'])
/** Official module-table ids the rc.1 layout bundle requires (static shell modules, never bundled). */
const staticModules = new Set(['@deepseek-ai/dsh-client-store'])
let staticExternalSeen = false
const externalPlugin = {
  name: 'dsh-shared-runtime',
  setup(b) {
    b.onResolve({ filter: /^(@deepseek-ai\/|react(?:\/|$)|react-dom(?:\/|$))/ }, (args) => {
      if (staticModules.has(args.path)) {
        staticExternalSeen = true
        return { path: args.path, external: true }
      }
      if (args.path.startsWith('@deepseek-ai/')) {
        throw new Error(`DSH private modules must not be imported by the fork client: ${args.path}`)
      }
      if (shared.has(args.path)) return { path: args.path, external: true }
      return undefined
    })
  },
}

const client = await build({
  entryPoints: [p('src/client/index.ts')],
  outfile: p('lib/client.bundle.js'),
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'browser',
  target: ['es2022', 'safari16'],
  jsx: 'automatic',
  minify: true,
  treeShaking: true,
  legalComments: 'none',
  // Match the official bundle's build-time constants: the browser has no `process`, so
  // the local-build badge metadata is fixed at build time instead of read from env at runtime.
  define: {
    'process.env.NODE_ENV': '"production"',
    'process.env.DSH_CLIENT_VERSION': '"0.4.0-rc.1"',
    'process.env.DSH_CLIENT_COMMIT_HASH': '"r6-fork"',
    'process.env.DSH_CLIENT_GIT_DIRTY': '"false"',
    'process.env.DSH_CLIENT_TITLE': '"DeepSeek Harness"',
  },
  logLevel: 'warning',
  plugins: [externalPlugin, cssModulesPlugin],
})
if (client.outputFiles.length !== 1) throw new Error('expected a single client bundle')
const js = client.outputFiles[0].text
// The rc.1 layout client always requires the shell-provided store module; fail the build if a refactor drops it.
if (!staticExternalSeen || !js.includes('require("@deepseek-ai/dsh-client-store")')) {
  throw new Error('fork ui-layout must externalize @deepseek-ai/dsh-client-store like the rc.1 layout bundle')
}
if (/sourceMappingURL|\bimport\s*\(/.test(js)) throw new Error('unexpected lazy loading or source map in fork client bundle')

const cssEntries = [...stylesheets.entries()]
  .map(([path, css]) => `${JSON.stringify(path)}:{text:()=>${JSON.stringify(css)}}`)
  .join(',')
const source = `window.__ModuleLoader__.load({id:${JSON.stringify(ID)},factory:require=>{var module={exports:{}};var exports=module.exports;${js}\nreturn module.exports},meta:()=>({stylesheets:{${cssEntries}}})});\n`
await mkdir(p('lib'), { recursive: true })
await writeFile(p('lib/client.js'), source, 'utf8')
await writeFile(p('lib/index.js'), '/** Host loader entry for the browser-only rail-only layout fork. */\nexport function apply() {}\n', 'utf8')
process.stdout.write(`fork build: ${ID} -> lib/client.js (${(source.length / 1024).toFixed(0)} KiB, ${stylesheets.size} stylesheet(s))\n`)
