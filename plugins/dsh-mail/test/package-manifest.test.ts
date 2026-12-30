import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const project = dirname(dirname(fileURLToPath(import.meta.url)))
const manifest = JSON.parse(readFileSync(join(project, 'package.json'), 'utf8'))

test('published entrypoints and the patch named by package metadata exist', () => {
  assert.equal(manifest.main, './lib/index.js')
  assert.equal(manifest.exports['.'], './lib/index.js')
  assert.equal(manifest.exports['./client'], './lib/client.js')
  assert.equal(manifest.exports['./package.json'], './package.json')
  assert.deepEqual(manifest.files.filter((entry: string) => entry.startsWith('lib')), ['lib'])
  for (const relative of [manifest.main, manifest.exports['.'], manifest.exports['./client'], manifest.dsh.bundle.patch, 'locale/en.json', 'locale/zh.json']) {
    assert.equal(existsSync(resolve(project, relative)), true, `${relative} must exist before running tests`)
  }
})

test('Node package exports expose both entrypoints and metadata to host discovery', () => {
  const fromProject = createRequire(join(project, 'package.json'))
  assert.equal(fromProject.resolve('@local/dsh-mail'), join(project, 'lib/index.js'))
  assert.equal(fromProject.resolve('@local/dsh-mail/client'), join(project, 'lib/client.js'))
  assert.equal(fromProject.resolve('@local/dsh-mail/package.json'), join(project, 'package.json'))
})

test('browser bundle registers under the package name it publishes', () => {
  const bundle = readFileSync(join(project, manifest.exports['./client']), 'utf8')
  const registration = /^window\.__ModuleLoader__\.load\(\{id:'([^']+)',factory:/.exec(bundle)
  assert.equal(registration?.[1], manifest.name)
  const clientDecl = manifest.dsh.client
  assert.equal(clientDecl.platform, 'web')
  assert.equal(typeof clientDecl.immediately, 'boolean')
  assert.ok(clientDecl.inject.every((name: string) => typeof name === 'string'))
})


test('manifest is portable: no repo-local file/workspace dependencies, host packages are peers and versions align to DSH 0.4', () => {
  const all = { ...manifest.dependencies, ...manifest.devDependencies }
  assert.equal(JSON.stringify(all).includes('file:'), false, 'no file: dependencies')
  assert.equal(JSON.stringify(all).includes('workspace:'), false, 'no workspace:* dependencies')
  assert.equal('@napi-rs/keyring' in all, false, 'unused native keyring dependency is gone')
  assert.equal('@matter/blocks' in all || '@matter/ui-matter' in all, false, 'matter packages are vendored')
  for (const peer of ['@deepseek-ai/dsh-tools', '@deepseek-ai/dsh-credentials', '@deepseek-ai/dsh-home-paths', '@deepseek-ai/dsh-llm', '@deepseek-ai/dsh-storage-domain', '@deepseek-ai/schemastery']) {
    assert.ok(peer in (manifest.peerDependencies ?? {}), `${peer} is a host-provided peer`)
    assert.equal(peer in (manifest.dependencies ?? {}), false, `${peer} is not a runtime dependency`)
  }
  assert.equal(manifest.engines.dsh, '>=0.4.0-alpha.1 <0.5.0')
  assert.match(manifest.engines.node, />=24/)
  assert.equal(manifest.files.includes('docs'), true)
  assert.equal(manifest.files.includes('.npmrc'), true)
  const lockText = readFileSync(join(project, 'package-lock.json'), 'utf8')
  assert.equal(lockText.includes('../../packages'), false, 'lockfile has no repo-local links')
  assert.match(lockText, /@deepseek-ai\/dsh-tools[\s\S]{0,120}0\.4\.0-rc\.1/)
})

test('client bundle externalizes only the official ui-primitives client entry and React', () => {
  const client = readFileSync(join(project, manifest.exports['./client']), 'utf8')
  const requires = [...new Set([...client.matchAll(/require\("([^"]+)"\)/g)].map(match => match[1]))].sort()
  assert.deepEqual(requires, ['@deepseek-ai/dsh-client-ui-primitives/client', 'react', 'react/jsx-runtime'])
  assert.ok(client.includes('@deepseek-ai/dsh-client-ui-primitives/client'))
})

test('plugin style overrides repeat their class to outrank later-loaded official primitive rules', () => {
  const client = readFileSync(join(project, manifest.exports['./client']), 'utf8')
  for (const selector of [
    '.ui_danger.ui_danger', '.ui_iconButton.ui_iconButton', '.ui_countBadge.ui_countBadge[data-tone=info]',
    '.CachedMail_mobileOnly.CachedMail_mobileOnly', '.BlockEditor_check.BlockEditor_check',
  ]) {
    assert.ok(client.includes(selector), `expected higher-specificity override ${selector}`)
  }
})

test('locale detail documents are localized single-image guides and the client bundle stays lightweight', () => {
  const en = JSON.parse(readFileSync(join(project, 'locale/en.json'), 'utf8'))
  const zh = JSON.parse(readFileSync(join(project, 'locale/zh.json'), 'utf8'))
  assert.equal(en.meta.detail, 'docs/DETAIL.md')
  assert.equal(zh.meta.detail, 'docs/DETAIL.zh.md')
  for (const detail of [en.meta.detail as string, zh.meta.detail as string]) {
    const text = readFileSync(join(project, detail), 'utf8').trim()
    const lines = text.split('\n').filter((line: string) => line.trim() !== '')
    assert.equal(lines.length, 1, `${detail} is exactly one image line`)
    assert.match(lines[0] ?? '', /^!\[[^\]]+\]\(preview\.svg\)$/)
    assert.equal(existsSync(join(project, 'docs/preview.svg')), true)
  }
  assert.notEqual(en.meta.title, '邮件')
  const host = readFileSync(join(project, manifest.main), 'utf8')
  const client = readFileSync(join(project, manifest.exports['./client']), 'utf8')
  assert.ok(host.length < 1024 * 1024, `host bundle stays small (${host.length} B)`)
  assert.ok(client.length < 2 * 1024 * 1024, `client bundle stays lightweight after editor replacement (${client.length} B)`)
  assert.equal(client.length < 8_000_000, true, 'client bundle is far smaller than the removed BlockNote/Mantine build')
  assert.equal(client.includes('BlockNote'), false)
  assert.equal(client.includes('mantine'), false)
})
