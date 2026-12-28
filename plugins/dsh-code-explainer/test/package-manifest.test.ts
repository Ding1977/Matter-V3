import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import vm from 'node:vm'

const root = join(import.meta.dirname, '..')
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
  name: string
  main: string
  exports: Record<string, string | { types?: string; default?: string }>
  files: string[]
  dsh: { bundle: { patch: string }; client: { platform: string; inject: string[] } }
}

test('package manifest exposes host, client, Typert and locale entrypoints that exist on disk', () => {
  assert.equal(manifest.name, '@matter/dsh-code-explainer')
  assert.equal(manifest.main, './lib/host/index.js')
  for (const relative of [
    'lib/host/index.js', 'lib/host/index.d.ts', 'lib/client.js', 'lib/typert.host.js', 'lib/typert.host.d.ts',
    'lib/typert.remote-client.js', 'lib/typert.remote-client.d.ts', 'lib/shared/remote-types.d.ts',
    'locale/zh.json', 'locale/en.json', 'icon.svg', 'cordis.patch.yml', 'README.md',
  ]) {
    assert.equal(existsSync(join(root, relative)), true, `${relative} must exist after build`)
  }
  assert.equal(typeof manifest.exports['./client'], 'string')
  assert.equal(manifest.dsh.client.platform, 'web')
  assert.ok(manifest.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-sidebar-right'))
  assert.ok(manifest.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-sidebar-documentpreview'))
  assert.ok(manifest.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-code-viewer'))
  assert.ok(manifest.files.includes('lib'))
  assert.ok(manifest.files.includes('lib/typert.host.js'))
  assert.ok(manifest.files.includes('lib/typert.remote-client.js'))
  const patch = readFileSync(join(root, manifest.dsh.bundle.patch), 'utf8')
  assert.match(patch, /id: dsh-code-explainer/)
  assert.match(patch, /@matter\/dsh-code-explainer/)
  const zh = JSON.parse(readFileSync(join(root, 'locale/zh.json'), 'utf8')) as { meta: { title: string; description: string } }
  const en = JSON.parse(readFileSync(join(root, 'locale/en.json'), 'utf8')) as { meta: { title: string; description: string } }
  assert.equal(zh.meta.title, '代码中文讲解')
  assert.ok(zh.meta.description.includes('一句话'))
  assert.notEqual(en.meta.title, zh.meta.title)
})

test('host build exports the plugin contract and the Typert artifacts name the Remote namespace', async () => {
  const host = await import('../lib/host/index.js') as Record<string, unknown>
  assert.equal(host.name, 'dsh-code-explainer')
  assert.equal(Array.isArray(host.inject), true)
  assert.equal(typeof host.apply, 'function')
  assert.equal(typeof host.Config, 'function')
  const remoteText = readFileSync(join(root, 'lib/typert.remote-client.js'), 'utf8')
  assert.ok(remoteText.includes('dshCodeExplainer'))
  assert.ok(remoteText.includes('TYPERT_REMOTE'))
  const hostTypert = readFileSync(join(root, 'lib/typert.host.js'), 'utf8')
  for (const method of ['getFileCard', 'explainSelection', 'getFileSource', 'getWorkspaceMap', 'getTour', 'getGlossary', 'getStatus']) {
    assert.ok(hostTypert.includes(method), `typert host missing ${method}`)
  }
})

test('client bundle registers a lazy ModuleLoader factory with scoped token-only stylesheet', () => {
  const source = readFileSync(join(root, 'lib/client.js'), 'utf8')
  const css = readFileSync(join(root, 'src/client/explainer.css'), 'utf8')
  assert.ok(source.startsWith('window.__ModuleLoader__.load({id:"@matter/dsh-code-explainer",factory:require=>{'))
  assert.equal(/sourceMappingURL/.test(source), false)
  assert.equal(/\bimport\s*\(/.test(source), false)
  assert.equal(source.includes('@deepseek-ai/dsh-client-'), false, 'client bundle must not import Harness client packages')
  assert.equal(source.includes('@deepseek-ai/'), false, 'generated remote client must inline remote-info and not import Harness packages')

  const requires = [...source.matchAll(/require\("([^"]+)"\)/g)].map(match => match[1])
  const unique = [...new Set(requires)].sort()
  assert.deepEqual(unique, ['react', 'react/jsx-runtime', 'zod'])
  assert.ok(source.length < 512 * 1024, `client bundle stays small (${source.length} B)`)

  const captured: Array<{ id: string; factory: unknown; meta?: () => { stylesheets?: Record<string, { text: (context?: unknown) => string }> } }> = []
  const sandboxWindow = { __ModuleLoader__: { load(registration: (typeof captured)[number]) { captured.push(registration) } } }
  vm.runInNewContext(source, { window: sandboxWindow })
  assert.equal(captured.length, 1)
  assert.equal(captured[0]!.id, '@matter/dsh-code-explainer')
  assert.equal(typeof captured[0]!.factory, 'function')
  const stylesheets = captured[0]!.meta!().stylesheets
  assert.ok(stylesheets !== undefined)
  const cssText = stylesheets['src/client/explainer.css']?.text()
  assert.equal(cssText, css)
  assert.equal(/(?:^|\})\s*(?:html|body|:root|:host)\b/m.test(css.replace(/\/\*[\s\S]*?\*\//g, '')), false)
  assert.equal(/(?:^|[;{\s])(?:color|background(?:-color)?|border(?:-color)?|fill|stroke)\s*:[^;{}]*(?:#[0-9a-f]{3,8}\b|rgba?\(|hsla?\()/i.test(css.replace(/\/\*[\s\S]*?\*\//g, '')), false)
  for (const token of ['--dsw-alias-bg-layer-1', '--dsw-alias-label-primary', '--dsw-alias-border-l2', '--dsw-alias-interactive-bg-hover', '--dsw-alias-button-primary-fill']) {
    assert.ok(css.includes(token), `stylesheet missing token ${token}`)
  }
  for (const marker of ['dsh-ce-panel', 'dsh-ce-doc', 'dsh-ce-filecard', 'dsh-ce-blockcard', '.dsh-ce-panel-tab', '@media (prefers-reduced-motion: reduce)']) {
    assert.ok(css.includes(marker), `stylesheet missing selector ${marker}`)
  }
})
