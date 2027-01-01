import { mkdir, writeFile } from 'node:fs/promises'
import { build } from 'esbuild'

const shared = { bundle: true, logLevel: 'warning', legalComments: 'none' }
// Same Node host boundary as before; only rebuild into lib when the client build has succeeded.
const host = await build({ ...shared, entryPoints: ['src/host/index.ts'], outfile: 'lib/index.js', format: 'esm', platform: 'node', target: 'node22', sourcemap: false, packages: 'external', write: false })

/**
 * React and its JSX runtime come from the DSH module loader. Bundling a second
 * instance breaks hooks and bloats the artifact, so every React specifier stays
 * external. The official UI primitives client entry is supplied by the DSH
 * module table for the same reason; it is the only `@deepseek-ai/*` module the
 * client face may import. Every other DeepSeek package must never be imported.
 */
const allowedOfficialClient = '@deepseek-ai/dsh-client-ui-primitives/client'
const externalPlugin = {
  name: 'dsh-shared-runtime',
  setup(build) {
    build.onResolve({ filter: /^(@deepseek-ai\/|react(?:\/|$)|react-dom(?:\/|$))/ }, args => {
      if (args.path === allowedOfficialClient) return { path: args.path, external: true }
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
const requires = [...new Set([...jsFile.text.matchAll(/require\("([^"]+)"\)/g)].map(match => match[1]))].sort()
const allowedRequires = new Set([allowedOfficialClient, 'react', 'react-dom', 'react/jsx-runtime'])
for (const specifier of requires) {
  if (!allowedRequires.has(specifier)) {
    throw new Error(`client bundle must only externalize the official ui-primitives baseline; found ${specifier}`)
  }
}
if (!requires.includes(allowedOfficialClient)) {
  throw new Error(`client bundle must externalize ${allowedOfficialClient}`)
}
// CSS Modules are emitted as a sibling stylesheet. The standalone loader has no
// package style manifest, so the compiled text travels with the module table
// entry and is installed under the plugin's own fiber lifetime.
const source = `${typeof cssFile === 'undefined' ? '' : `var __DSH_MAIL_STYLES__ = ${JSON.stringify(cssFile.text)};\n`}${jsFile.text}`
const module = `window.__ModuleLoader__.load({id:'@local/dsh-mail',factory:function(require){\nvar module={exports:{}};var exports=module.exports;\n${source}\nreturn module.exports;\n}});\n`
await mkdir('lib', { recursive: true })
await writeFile('lib/client.js', module, 'utf8')
await writeFile('lib/index.js', host.outputFiles.find(file => file.path.endsWith('index.js')).text, 'utf8')
process.stdout.write(`built host + client with loader-provided React and official ui-primitives (${requires.length} external requests)\n`)
