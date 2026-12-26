/**
 * Build @matter/dsh-bots: Typert artifacts, host TypeScript output, and the
 * browser Client bundle registered with DSH's module loader.
 *
 * The Client bundle is self-contained CJS: React and zod are supplied by the
 * DSH module table (never bundled), the generated Typert remote definition and
 * its tiny remote-info helper are inlined, and the sidebar stylesheet is
 * exposed through module metadata (`meta().stylesheets`) instead of injecting
 * DOM during factory execution.
 */
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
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

const sharedRuntime = new Set(['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', 'zod'])
const inlineProtocol = '@deepseek-ai/dsh-typert-protocol/remote-info'
const runtimePlugin = {
  name: 'dsh-bots-client-runtime',
  setup(b) {
    b.onResolve({ filter: /^(@deepseek-ai\/|react(?:\/|$)|react-dom(?:\/|$)|zod(?:\/|$)|\.\.\/\.\.\/lib\/typert\.remote-client\.js)/ }, args => {
      if (args.path === inlineProtocol) return undefined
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
  plugins: [runtimePlugin],
})
if (client.outputFiles.length !== 1) throw new Error('expected a single client bundle')
const js = client.outputFiles[0].text
if (/sourceMappingURL|\bimport\s*\(/.test(js)) {
  throw new Error('unexpected lazy loading or source map reference in the client bundle')
}
if (/from\s*["']@deepseek-ai\/dsh-client-|\brequire\(["']@deepseek-ai\/(?!dsh-typert-protocol)/.test(js)) {
  throw new Error('client bundle must not import Harness client/private packages')
}

const css = await readFile(p('src/client/sidebar.css'), 'utf8')
const cssWithoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '')
if (/sourceMappingURL|\b(?:localStorage|sessionStorage|eval\s*\(|new Function\s*\()/.test(cssWithoutComments)) {
  throw new Error('unexpected executable content in sidebar CSS')
}
if (/(?:^|\})\s*(?:html|body|:root|:host)\b/.test(cssWithoutComments)) {
  throw new Error('sidebar CSS must remain scoped to its root/attribute selectors')
}
if (/<\/style>/.test(css)) throw new Error('unsafe sequence in inline stylesheet')
if (/(?:^|[;{]|\s)(?:color|background(?:-color)?|border(?:-color)?|fill|stroke)\s*:[^;{}]*(?:#[0-9a-f]{3,8}\b|rgba?\(|hsla?\()/i.test(cssWithoutComments)) {
  throw new Error('sidebar CSS colors must come from --dsw-alias-* tokens (literal colors only for artwork)')
}

// ModuleLoader factory shape matches the installed DSH 0.4 client bundles.
const source = `window.__ModuleLoader__.load({id:${JSON.stringify('@matter/dsh-bots')},factory:require=>{var module={exports:{}};var exports=module.exports;${js}\nreturn module.exports},meta:()=>({stylesheets:{"src/client/sidebar.css":{text:()=>${JSON.stringify(css)}}}})});\n`
await mkdir(p('lib'), { recursive: true })
await writeFile(p('lib/client.js'), source, 'utf8')
process.stdout.write(`build: host + Typert artifacts + client shell (${(source.length / 1024).toFixed(0)} KiB)\n`)
