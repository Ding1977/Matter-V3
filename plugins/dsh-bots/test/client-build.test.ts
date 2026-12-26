/** Static checks for the sidebar stylesheet constraints and built Client module bundle. */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import vm from 'node:vm'

const root = join(import.meta.dirname, '..')

test('sidebar CSS stays scoped, token-only, and covers desktop/reduced-motion/coarse-pointer rules', () => {
  const css = readFileSync(join(root, 'src/client/sidebar.css'), 'utf8')
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '')
  assert.equal(/(?:^|\})\s*(?:html|body|:root|:host)\b/m.test(withoutComments), false)
  assert.equal(/(?:^|[;{\s])(?:color|background(?:-color)?|border(?:-color)?|fill|stroke|box-shadow)\s*:[^;{}]*(?:#[0-9a-f]{3,8}\b|rgba?\(|hsla?\()/i.test(withoutComments), false)
  assert.equal(/<\/style>/.test(css), false)
  for (const needle of [
    '--dsw-alias-label-primary',
    '--dsw-alias-label-tertiary',
    '--dsw-alias-interactive-bg-hover',
    '--dsw-alias-interactive-bg-active',
    '--dsw-alias-border-l2',
    '--dsw-alias-tooltip-bg',
    '--dsh-sidebar-inline-padding: 8px',
    '--dsh-sidebar-row-padding: 12px',
    '--dsh-sidebar-label-gap: 6px',
    '--dsh-sidebar-paint-inset: 3px',
    '--dsh-scrollbar-thumb: transparent',
    "[data-platform='darwin'] .dsh-bots-root",
    "[data-platform='darwin'] .dsh-bots-top",
    '[data-platform=\'darwin\'] .dsh-bots-brand',
    '[data-windows-titlebar] .dsh-bots-root .dsh-bots-toggle',
    '--dsh-windows-menu-start: 84px',
    '[data-fullscreen] .dsh-bots-top',
    '@media (prefers-reduced-motion: reduce)',
    '@media (pointer: coarse)',
    '.dsh-bots-root.is-fading > *',
    '.dsh-bots-rail-toggle .dsh-bots-toggle-glyph',
    '.dsh-bots-traffic-red',
    '@media (hover: hover)',
  ]) {
    assert.ok(css.includes(needle), `sidebar.css is missing ${needle}`)
  }
})

test('built client bundle registers a lazy ModuleLoader factory with sidebar stylesheet metadata', () => {
  const bundlePath = join(root, 'lib/client.js')
  assert.equal(existsSync(bundlePath), true, 'run npm run build before tests (npm run check does)')
  const source = readFileSync(bundlePath, 'utf8')
  const css = readFileSync(join(root, 'src/client/sidebar.css'), 'utf8')
  assert.ok(source.startsWith('window.__ModuleLoader__.load({id:"@matter/dsh-bots",factory:require=>{'))
  assert.equal(/sourceMappingURL/.test(source), false)
  assert.equal(/\bimport\s*\(/.test(source), false)
  assert.equal(source.includes('@deepseek-ai/dsh-client-'), false)

  const requires = [...source.matchAll(/require\("([^"]+)"\)/g)].map(match => match[1])
  const unique = [...new Set(requires)].sort()
  assert.deepEqual(unique, ['react', 'react-dom', 'react/jsx-runtime', 'zod'])

  const captured: Array<{ id: string; factory: unknown; meta?: () => { stylesheets?: Record<string, { text: (context?: unknown) => string }> } }> = []
  const sandboxWindow = { __ModuleLoader__: { load(registration: (typeof captured)[number]) { captured.push(registration) } } }
  vm.runInNewContext(source, { window: sandboxWindow })
  assert.equal(captured.length, 1)
  const registration = captured[0]!
  assert.equal(registration.id, '@matter/dsh-bots')
  assert.equal(typeof registration.factory, 'function')
  assert.equal(typeof registration.meta, 'function')
  const stylesheets = registration.meta!().stylesheets
  assert.ok(stylesheets !== undefined)
  const resource = stylesheets['src/client/sidebar.css']
  assert.ok(resource !== undefined)
  const text = resource.text({ asset: (ref: string) => ref })
  assert.equal(text, css)
  assert.ok(text.includes('.dsh-bots-root'))
  assert.ok(text.includes('--dsw-alias-bg-layer-1'))
})
