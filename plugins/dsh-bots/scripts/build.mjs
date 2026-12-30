/**
 * Build @matter/dsh-bots: Typert artifacts, host TypeScript output, the
 * browser Client bundle registered with DSH's module loader, and the bundled
 * two-column sidebar fork (`@matter/ui-sidebar-two-column`) plus its rail-only
 * layout fork (`@matter/ui-layout-two-column`, bundle id `@deepseek-ai/dsh-client-ui-layout`).
 *
 * The Client bundle is self-contained CJS: React and the official shared
 * primitives (`@deepseek-ai/dsh-client-ui-primitives/client`) are supplied by
 * the DSH module table (never bundled), the generated Typert remote definition
 * and its tiny remote-info helper are inlined, and the CSS Modules stylesheets
 * are exposed through module metadata (`meta().stylesheets`) instead of
 * injecting DOM during factory execution.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const pluginRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const p = (...parts) => join(pluginRoot, ...parts)

await rm(p('lib'), { recursive: true, force: true })

execFileSync(process.execPath, [p('scripts/generate-typert.mjs')], { cwd: pluginRoot, stdio: 'inherit' })
execFileSync(process.execPath, [p('node_modules/typescript/bin/tsc'), '-p', p('tsconfig.build.json')], {
  cwd: pluginRoot,
  stdio: 'inherit',
})

/** Six-character class scope per package-relative stylesheet path (mirrors official rc.1 bundles). */
function scopeOf(path) {
  const digest = createHash('sha1').update(path).digest()
  const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'
  let value = ''
  for (let index = 0; index < 6; index += 1) value += alphabet[digest[index] % alphabet.length]
  return value[0].toUpperCase() + value.slice(1)
}

/** Scope `.class` selectors and collect the `{ local: scoped }` export map. */
function scopeCss(source, scope) {
  const mapping = new Map()
  // Mark every module class before emitting: compound selectors like `.root.collapsed`
  // are two local classes, so the second must resolve to the first's scoped name.
  const locals = new Set()
  const stripped = source.replace(/\/\*[\s\S]*?\*\//g, '')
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
      const key = relative(pluginRoot, full).split(sep).join('/')
      const { css, exports } = scopeCss(await readFile(full, 'utf8'), scopeOf(key))
      stylesheets.set(key, css)
      return { contents: `export default ${JSON.stringify(exports)};`, loader: 'js' }
    })
  },
}

const sharedRuntime = new Set(['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', 'zod'])
const inlineProtocol = '@deepseek-ai/dsh-typert-protocol/remote-info'
const allowedOfficialClient = '@deepseek-ai/dsh-client-ui-primitives/client'
const runtimePlugin = {
  name: 'dsh-bots-client-runtime',
  setup(b) {
    b.onResolve({ filter: /^(@deepseek-ai\/|react(?:\/|$)|react-dom(?:\/|$)|zod(?:\/|$)|\.\.\/\.\.\/lib\/typert\.remote-client\.js)/ }, (args) => {
      if (args.path === inlineProtocol) return undefined
      if (args.path === allowedOfficialClient) return { path: args.path, external: true }
      if (args.path.startsWith('@deepseek-ai/')) {
        throw new Error(`DSH private modules must not be imported by the client face: ${args.path}`)
      }
      if (sharedRuntime.has(args.path)) return { path: args.path, external: true }
      if (args.path === '../../lib/typert.remote-client.js' || args.path.endsWith('/lib/typert.remote-client.js')) return undefined
      return undefined
    })
  },
}

const client = await build({
  entryPoints: [p('src/client/index.tsx')],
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
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'warning',
  plugins: [cssModulesPlugin, runtimePlugin],
})
if (client.outputFiles.length !== 1) throw new Error('expected a single client bundle')
const js = client.outputFiles[0].text
if (/sourceMappingURL|\bimport\s*\(/.test(js)) {
  throw new Error('unexpected lazy loading or source map reference in the client bundle')
}
if (/from\s*["']@deepseek-ai\/dsh-client-|\brequire\(["']@deepseek-ai\/(?!dsh-typert-protocol|dsh-client-ui-primitives\/client)/.test(js)) {
  throw new Error('client bundle must only externalize the official ui-primitives baseline')
}

const cssEntries = [...stylesheets.entries()]
  .map(([path, css]) => `${JSON.stringify(path)}:{text:()=>${JSON.stringify(css)}}`)
  .join(',')

// ModuleLoader factory shape matches the installed DSH 0.4 client bundles.
const source = `window.__ModuleLoader__.load({id:${JSON.stringify('@matter/dsh-bots')},factory:require=>{var module={exports:{}};var exports=module.exports;${js}\nreturn module.exports},meta:()=>({stylesheets:{${cssEntries}}})});\n`
await mkdir(p('lib'), { recursive: true })
await writeFile(p('lib/client.js'), source, 'utf8')

// Bundled two-column sidebar fork (`@matter/ui-sidebar-two-column`) and its
// rail-only layout fork (`@deepseek-ai/dsh-client-ui-layout` module id): built
// with the same CSS Modules/provenance rules so the bundle patch inserts both rows.
execFileSync(process.execPath, [p('fork/ui-sidebar/scripts/build.mjs')], { cwd: pluginRoot, stdio: 'inherit' })
execFileSync(process.execPath, [p('fork/ui-layout/scripts/build.mjs')], { cwd: pluginRoot, stdio: 'inherit' })

process.stdout.write(`build: host + Typert artifacts + client face (${(source.length / 1024).toFixed(0)} KiB, ${stylesheets.size} stylesheet(s)) + fork\n`)
