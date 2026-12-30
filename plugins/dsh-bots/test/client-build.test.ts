/** Static checks for the CSS Modules constraints, built Client bundle, and bundled sidebar fork. */
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import vm from 'node:vm'

const root = join(import.meta.dirname, '..')

test('client CSS Modules stay scoped, token-only, and cover reduced-motion/coarse-pointer rules', () => {
  const css = readFileSync(join(root, 'src/client/workspace/BotsWorkspace.module.css'), 'utf8')
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '')
  assert.equal(/(?:^|\})\s*(?:html|body|:root|:host)\b/m.test(withoutComments), false)
  assert.equal(/(?:^|[;{\s])(?:color|background(?:-color)?|border(?:-color)?|fill|stroke|box-shadow)\s*:[^;{}]*(?:#[0-9a-f]{3,8}\b|rgba?\(|hsla?\()/i.test(withoutComments), false)
  assert.equal(/<\/style>/.test(css), false)
  for (const needle of [
    '--dsw-alias-label-primary',
    '--dsw-alias-label-secondary',
    '--dsw-alias-label-tertiary',
    '--dsw-alias-interactive-bg-hover',
    '--dsw-alias-interactive-bg-active',
    '--dsw-alias-border-l2',
    '--dsw-alias-bg-layer-1',
    '--dsw-alias-bg-layer-2',
    '--dsw-alias-state-warn-tertiary',
    '--dsw-alias-state-error-primary',
    '--dsw-alias-button-primary-fill',
    '--dsw-alias-toast-bg',
    '@media (prefers-reduced-motion: reduce)',
    '@media (pointer: coarse)',
    '@media (max-width: 760px)',
    '.railList',
    '.panelTabs',
    '.panelTabActive',
    '.linkTab',
    '.linkTable',
    '.workersBlock',
    '.workersRow',
    '.trailing',
    '.visuallyHidden',
  ]) {
    assert.ok(css.includes(needle), `BotsWorkspace.module.css is missing ${needle}`)
  }
  // Only *.module.css files exist under src/client (no global stylesheet remains).
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? walk(join(dir, entry.name)) : entry.name.endsWith('.css') ? [join(dir, entry.name)] : [])
  const cssFiles = walk(join(root, 'src/client')).map(file => file.slice(root.length + 1))
  assert.deepEqual(cssFiles, ['src/client/workspace/BotsWorkspace.module.css'])
})

test('built client bundle registers a lazy ModuleLoader factory with scoped stylesheet metadata and only official primitives external', () => {
  const bundlePath = join(root, 'lib/client.js')
  assert.equal(existsSync(bundlePath), true, 'run npm run build before tests (npm run check does)')
  const source = readFileSync(bundlePath, 'utf8')
  assert.ok(source.startsWith('window.__ModuleLoader__.load({id:"@matter/dsh-bots",factory:require=>{'))
  assert.equal(/sourceMappingURL/.test(source), false)
  assert.equal(/\bimport\s*\(/.test(source), false)
  // Only the allowed official primitives subpath may appear as an external import.
  const externalSpecifiers = [...source.matchAll(/@deepseek-ai\/[a-z0-9/_-]+/g)].map(match => match[0])
  const allowed = new Set(['@deepseek-ai/dsh-client-ui-primitives/client', '@deepseek-ai/dsh-typert-protocol/remote-info'])
  for (const specifier of externalSpecifiers) {
    assert.ok(allowed.has(specifier), `unexpected official import ${specifier}`)
  }

  const requires = [...source.matchAll(/require\("([^"]+)"\)/g)].map(match => match[1])
  const unique = [...new Set(requires)].sort()
  assert.deepEqual(unique, ['@deepseek-ai/dsh-client-ui-primitives/client', 'react', 'react-dom', 'react/jsx-runtime', 'zod'])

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
  const resource = stylesheets['src/client/workspace/BotsWorkspace.module.css']
  assert.ok(resource !== undefined)
  const text = resource.text({ asset: (ref: string) => ref })
  assert.ok(text.includes('_railList'))
  assert.ok(text.includes('--dsw-alias-bg-layer-1'))
  // Scoped class names never leak an unscoped local selector.
  assert.equal(/\.\s*railList\b/.test(text), false)
})

test('bundled sidebar fork registers @matter/ui-sidebar-two-column with its own ModuleLoader id and two-column markers', () => {
  const forkPath = join(root, 'fork/ui-sidebar/lib/client.js')
  assert.equal(existsSync(forkPath), true, 'run npm run build before tests (npm run check does)')
  const source = readFileSync(forkPath, 'utf8')
  assert.ok(source.startsWith('window.__ModuleLoader__.load({id:"@matter/ui-sidebar-two-column",factory:require=>{'))
  assert.equal(/sourceMappingURL/.test(source), false)
  assert.equal(/\bimport\s*\(/.test(source), false)
  const externalSpecifiers = [...source.matchAll(/@deepseek-ai\/[a-z0-9/_-]+/g)].map(match => match[0])
  const allowed = new Set(['@deepseek-ai/dsh-client-ui-primitives/client'])
  for (const specifier of externalSpecifiers) {
    assert.ok(allowed.has(specifier), `unexpected official import ${specifier}`)
  }
  const requires = [...source.matchAll(/require\("([^"]+)"\)/g)].map(match => match[1])
  const unique = [...new Set(requires)].sort()
  assert.deepEqual(unique, ['@deepseek-ai/dsh-client-ui-primitives/client', 'react', 'react/jsx-runtime'])

  const captured: Array<{ id: string; meta?: () => { stylesheets?: Record<string, { text: () => string }> } }> = []
  const sandboxWindow = { __ModuleLoader__: { load(registration: (typeof captured)[number]) { captured.push(registration) } } }
  vm.runInNewContext(source, { window: sandboxWindow })
  assert.equal(captured.length, 1)
  assert.equal(captured[0]!.id, '@matter/ui-sidebar-two-column')
  const stylesheets = captured[0]!.meta!().stylesheets ?? {}
  const text = Object.values(stylesheets).map(resource => resource.text()).join('\n')
  assert.ok(text.includes('--dsh-rail-width: 56px'))
  assert.ok(text.includes('var(--dsw-alias-interactive-bg-active)'))
  // CSS Modules `:global(...)` is unwrapped at build time; a literal :global() in
  // the published CSS is dropped by browsers, silently disabling the darwin rules.
  assert.equal(/:global\(/.test(text), false)
  assert.ok(text.includes("html[data-platform='darwin']:not([data-fullscreen])"))
  assert.ok(/_topStrip\b/.test(text))
  assert.ok(text.includes('html[data-fullscreen]'))
  assert.ok(/_railOnly\b/.test(text))
  // Compound module selectors (`.root.collapsed`, `.iconButton.toggle`) scope every class; a bare
  // `.collapsed`/`.toggle` never matches the scoped DOM class names.
  assert.equal(/\.(?:root|collapsed|toggle|railOnly|topStrip)\b(?![_])/.test(text.replace(/[A-Za-z0-9]+_(?:root|collapsed|toggle|railOnly|topStrip)\b/g, '')), false)
  assert.match(text, /html\[data-platform='darwin'\][^{]*\.\w+_root\.\w+_collapsed\s+\.\w+_railOnly\s*\{/)
  // macOS glass sidebar: rail transparent, New Session glass fills (incl. collapsed), scroll fade hidden.
  assert.match(text, /\[data-platform='darwin'\]\s+\.\w+_rail\s*\{\s*background:\s*transparent;/)
  assert.match(text, /\.\w+_rail\s*\{[^}]*background:\s*var\(--dsw-specific-sidebar-fill\)/)
  assert.match(text, /\[data-platform='darwin'\]\s+:where\(\.\w+_root:not\(\[role='dialog'\]\)\)\s+\.\w+_newSession\s*\{\s*transition:\s*background-color/)
  assert.match(text, /\[data-platform='darwin'\]:not\(\[data-fullscreen\]\)\s+:where\(\.\w+_root:not\(\[role='dialog'\]\)\)\s+\.\w+_newSession\s*\{\s*background:\s*var\(--dsw-specific-sidebar-glass-fill\)/)
  assert.match(text, /\[data-platform='darwin'\]:not\(\[data-fullscreen\]\)\s+:where\(\.\w+_root:not\(\[role='dialog'\]\)\)\.\w+_collapsed\s+\.\w+_newSession\s*\{\s*background:\s*var\(--dsw-specific-sidebar-glass-collapsed-fill\)/)
  assert.match(text, /\[data-platform='darwin'\]\s+\.\w+_scrollFade\s*\{\s*opacity:\s*1;/)
  assert.match(text, /\[data-platform='darwin'\]:not\(\[data-fullscreen\]\)\s+\.\w+_scrollFade\s*\{\s*opacity:\s*0;/)
  assert.ok(text.includes('var(--dsw-specific-sidebar-glass-hover)'))
  assert.ok(text.includes('var(--dsw-specific-sidebar-glass-collapsed-hover)'))
  assert.match(text, /\.\w+_newSession\s*\{[^}]*background:\s*var\(--dsw-alias-button-elevated-fill\)/)
  assert.ok(source.includes('data-two-column-root'))
  assert.ok(source.includes('data-two-column-rail'))
  assert.ok(source.includes('data-two-column-rail-only'))
  assert.ok(source.includes('data-panel-list-empty') === false)
  assert.ok(source.includes('sidebar.rail.list'))
  assert.ok(source.includes('sidebar.workspaces'))
  // The fork never uses the official package name so the two rows stay distinguishable.
  assert.equal(source.includes('id:"@deepseek-ai/dsh-client-ui-sidebar"'), false)
  const forkPkg = JSON.parse(readFileSync(join(root, 'fork/ui-sidebar/package.json'), 'utf8')) as { name: string; dsh: { client: { platform: string } } }
  assert.equal(forkPkg.name, '@matter/ui-sidebar-two-column')
  assert.equal(forkPkg.dsh.client.platform, 'web')
})

test('bundled layout fork registers the official ui-layout module id with rail-only CSS markers', () => {
  const forkPath = join(root, 'fork/ui-layout/lib/client.js')
  assert.equal(existsSync(forkPath), true, 'run npm run build before tests (npm run check does)')
  const source = readFileSync(forkPath, 'utf8')
  // The fork keeps the official package id so the boot graph row and every dsh.client.inject consumer resolve.
  assert.ok(source.startsWith('window.__ModuleLoader__.load({id:"@deepseek-ai/dsh-client-ui-layout",factory:require=>{'))
  assert.equal(/sourceMappingURL/.test(source), false)
  assert.equal(/\bimport\s*\(/.test(source), false)
  // Only the shell-provided static modules (store) may be external; the rc.1 layout client requires them.
  // The medallion id in the bundle header names the module itself.
  const body = source.slice(source.indexOf('factory:require=>{'))
  const externalSpecifiers = [...body.matchAll(/@deepseek-ai\/[a-z0-9/_-]+/g)].map(match => match[0])
  const allowed = new Set(['@deepseek-ai/dsh-client-store'])
  for (const specifier of externalSpecifiers) {
    assert.ok(allowed.has(specifier), `unexpected official import ${specifier}`)
  }
  const requires = [...source.matchAll(/require\("([^"]+)"\)/g)].map(match => match[1])
  const unique = [...new Set(requires)].sort()
  assert.deepEqual(unique, ['@deepseek-ai/dsh-client-store', 'react', 'react/jsx-runtime'])

  const captured: Array<{ id: string; meta?: () => { stylesheets?: Record<string, { text: () => string }> } }> = []
  const sandboxWindow = { __ModuleLoader__: { load(registration: (typeof captured)[number]) { captured.push(registration) } } }
  vm.runInNewContext(source, { window: sandboxWindow })
  assert.equal(captured.length, 1)
  assert.equal(captured[0]!.id, '@deepseek-ai/dsh-client-ui-layout')
  const stylesheets = captured[0]!.meta!().stylesheets ?? {}
  assert.deepEqual(Object.keys(stylesheets), ['src/client/AppFrame.module.css'])
  const text = Object.values(stylesheets).map(resource => resource.text()).join('\n')
  // rc.1 layout CSS (darwin glass column, drawer, handles) survives the fork build, including :global unwrap.
  assert.ok(text.includes('--dsw-alias-bg-base'))
  assert.ok(text.includes("data-platform='darwin'"))
  assert.ok(text.includes('--dsw-specific-sidebar-tint'))
  assert.equal(/:global\(/.test(text), false)
  // Rail-only extension markers: frame root attribute, sidebar owner flag, track toggle and drag handle guards.
  assert.ok(source.includes('data-sidebar-rail-only'))
  assert.ok(source.includes('data-sidebar-collapsed'))
  assert.ok(source.includes('railOnly'))
  assert.ok(source.includes('sidebar.rail.list'))
  // The fork's own package name is the official id (the official row is point-disabled by the patch).
  const forkPkg = JSON.parse(readFileSync(join(root, 'fork/ui-layout/package.json'), 'utf8')) as { name: string; dsh: { client: { platform: string } } }
  assert.equal(forkPkg.name, '@deepseek-ai/dsh-client-ui-layout')
  assert.equal(forkPkg.dsh.client.platform, 'web')
})
