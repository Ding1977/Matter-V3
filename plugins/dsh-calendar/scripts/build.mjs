import { build } from 'esbuild';
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const p = (...parts) => path.join(root, ...parts);
const out = p('lib');
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

await build({
  entryPoints: [p('src/index.ts')], outfile: p('lib/index.js'), format: 'esm', platform: 'node',
  bundle: true, target: 'node24', logLevel: 'warning',
});

// esbuild's browser bundles are loaded by DSH's own module loader. React and JSX runtime
// must be supplied by that loader, never bundled as a second React instance.
const shared = ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'];
const externalPlugin = {
  name: 'dsh-shared-runtime', setup(b) {
    b.onResolve({ filter: /^(@deepseek-ai\/|react(?:\/|$)|react-dom(?:\/|$))/ }, args => {
      if (args.path.startsWith('@deepseek-ai/') && args.importer && !args.importer.includes('node_modules')) throw new Error('DSH private modules must not be imported');
      if (shared.some(id => args.path === id || args.path.startsWith(id + '/')) || args.path === 'react-dom') return { path: args.path, external: true };
      return undefined;
    });
  },
};
const client = await build({
  entryPoints: [p('src/client.tsx')], outfile: p('lib/client.factory.js'), format: 'cjs', platform: 'browser', jsx: 'automatic',
  bundle: true, write: false, target: ['es2022', 'safari16'], minify: true, treeShaking: true, legalComments: 'none', plugins: [externalPlugin],
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'warning',
});
if (client.outputFiles.length !== 1) throw new Error('expected a single client factory');
const js = client.outputFiles[0].text;
if (/sourceMappingURL|\bimport\s*\(/.test(js)) throw new Error('unexpected lazy loading / source map reference in single-file client');

const own = `${await readFile(p('src/calendar.css'), 'utf8')}\n${await readFile(p('src/ui/layout/layout.css'), 'utf8')}`;
if (/sourceMappingURL|\b(?:localStorage|sessionStorage|document\.|window\.|eval\s*\(|new Function\s*\()/.test(own.replace(/\/\*[\s\S]*?\*\//g, ''))) throw new Error('unexpected executable content in calendar CSS');
if (/(?:^|\})\s*(?:html|body|:root|:host)\b/.test(own.replace(/\/\*[\s\S]*?\*\//g, ''))) throw new Error('calendar CSS must remain scoped to its root');
if (own.includes('</style>')) throw new Error('unsafe sequence in inline stylesheet');
const stylesheet = own;
// ModuleLoader factory shape, verified against the installed DSH 0.4 client bundles.
const source = `window.__ModuleLoader__.load({id:${JSON.stringify('@matter/dsh-calendar')},factory:require=>{var module={exports:{}};var exports=module.exports;${js}\nreturn module.exports},meta:()=>({stylesheets:{"src/calendar.css":{text:context=>${JSON.stringify(stylesheet)}}}})});`;
await writeFile(p('lib/client.js'), source);
console.log(`built host + client (${(source.length / 1024).toFixed(0)} KiB; self-contained scoped stylesheet)`);
