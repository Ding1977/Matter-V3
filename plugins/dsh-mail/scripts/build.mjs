import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { build } from 'esbuild'

const shared = { bundle: true, logLevel: 'warning', legalComments: 'none' }
const manifest = JSON.parse(await readFile('package.json', 'utf8'))
// Host runtime dependencies stay external. Repository-only block helpers are
// devDependencies, so bundling them keeps a Git-installed package self-contained.
const hostExternal = Object.keys(manifest.dependencies).flatMap(name => [name, `${name}/*`])
// Same Node host boundary as before; only rebuild into lib when the client build has succeeded.
const host = await build({ ...shared, entryPoints: ['src/host/index.ts'], outfile: 'lib/index.js', format: 'esm', platform: 'node', target: 'node22', sourcemap: false, external: hostExternal, write: false })

/**
 * React and its JSX runtime come from the DSH module loader. Bundling a second
 * instance breaks hooks and bloats the artifact, so every React specifier stays
 * external. Harness Client packages are external for the same reason and must
 * never be imported.
 */
const externalPlugin = {
  name: 'dsh-shared-runtime',
  setup(build) {
    build.onResolve({ filter: /^(@deepseek-ai\/|react(?:\/|$)|react-dom(?:\/|$))/ }, args => {
      if (args.path.startsWith('@deepseek-ai/') && args.importer && !args.importer.includes('node_modules')) {
        throw new Error(`DSH private modules must not be imported: ${args.path}`)
      }
      return { path: args.path, external: true }
    })
  },
}

const client = await build({
  ...shared,
  entryPoints: ['src/client/apply/index.tsx'],
  outfile: 'lib/client.bundle.js',
  format: 'cjs',
  platform: 'browser',
  target: 'es2020',
  jsx: 'automatic',
  loader: { '.module.css': 'local-css' },
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [externalPlugin],
  write: false,
})
const jsFile = client.outputFiles.find(file => file.path.endsWith('.js'))
const cssFile = client.outputFiles.find(file => file.path.endsWith('.css'))
if (!jsFile) throw new Error('client build produced no JavaScript output')
// CSS Modules are emitted as a sibling stylesheet. The standalone loader has no
// package style manifest, so the compiled text travels with the module table
// entry and is installed under the plugin's own fiber lifetime.
const source = `${typeof cssFile === 'undefined' ? '' : `var __DSH_MAIL_STYLES__ = ${JSON.stringify(cssFile.text)};\n`}${jsFile.text}`
const module = `window.__ModuleLoader__.load({id:'@local/dsh-mail',factory:function(require){\nvar module={exports:{}};var exports=module.exports;\n${source}\nreturn module.exports;\n}});\n`
await mkdir('lib', { recursive: true })
await writeFile('lib/client.js', module, 'utf8')
await writeFile('lib/index.js', host.outputFiles.find(file => file.path.endsWith('index.js')).text, 'utf8')
process.stdout.write('built host + client with loader-provided React\n')
