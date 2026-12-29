import { mkdir, writeFile } from 'node:fs/promises'
import { build } from 'esbuild'

const shared = { bundle: true, logLevel: 'warning', legalComments: 'none' }
const host = await build({
  ...shared,
  entryPoints: ['src/host/index.ts'],
  outfile: 'lib/index.js',
  format: 'esm',
  platform: 'node',
  target: 'node24',
  sourcemap: false,
  packages: 'external',
  write: false,
})

/** React and JSX runtime come from DSH's module loader; never bundle a second React instance. */
const externalPlugin = {
  name: 'dsh-shared-runtime',
  setup(build) {
    build.onResolve({ filter: /^(@deepseek-ai\/|react(?:\/|$)|react-dom(?:\/|$))/ }, args => {
      if (args.path.startsWith('@deepseek-ai/') && args.importer && !args.importer.includes('node_modules')) {
        throw new Error(`DSH private modules must not be imported in the client: ${args.path}`)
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
  target: 'es2022',
  jsx: 'automatic',
  loader: { '.module.css': 'local-css' },
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [externalPlugin],
  write: false,
})
const jsFile = client.outputFiles.find(file => file.path.endsWith('.js'))
const cssFile = client.outputFiles.find(file => file.path.endsWith('.css'))
if (jsFile === undefined) throw new Error('client build produced no JavaScript output')
const source = `${cssFile === undefined ? '' : `var __DSH_BROWSER_STYLES__ = ${JSON.stringify(cssFile.text)};\n`}${jsFile.text}`
const module = `window.__ModuleLoader__.load({id:'@matter/dsh-browser',factory:function(require){\nvar module={exports:{}};var exports=module.exports;\n${source}\nreturn module.exports;\n}});\n`
await mkdir('lib', { recursive: true })
await writeFile('lib/client.js', module, 'utf8')
await writeFile('lib/index.js', host.outputFiles.find(file => file.path.endsWith('index.js')).text, 'utf8')
process.stdout.write('built host + client with loader-provided React\n')
