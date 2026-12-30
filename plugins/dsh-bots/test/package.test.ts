import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

const root = join(import.meta.dirname, '..')

function readJson(path: string): Record<string, any> {
  return JSON.parse(readFileSync(join(root, path), 'utf8')) as Record<string, any>
}

test('package manifest declares DSH 0.4 bundle, client, Typert, Remote, and display metadata', () => {
  const pkg = readJson('package.json')
  assert.equal(pkg.name, '@matter/dsh-bots')
  assert.deepEqual(pkg.engines, { node: '>=24', dsh: '>=0.4.0-alpha.1 <0.5.0' })
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.icon, './icon.svg')
  assert.equal(pkg.dsh.manifestVersion, 1)
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(pkg.dsh.client.platform, 'web')
  assert.deepEqual(pkg.dsh.client.inject, [
    '@deepseek-ai/dsh-api-session-controller',
    '@deepseek-ai/dsh-api-workspace-controller',
    '@deepseek-ai/dsh-client-ui-renderer',
    '@deepseek-ai/dsh-client-ui-layout',
    '@deepseek-ai/dsh-client-ui-session',
    '@deepseek-ai/dsh-client-ui-workspace',
    '@deepseek-ai/dsh-client-locale',
    '@deepseek-ai/dsh-client-shortcuts',
  ])

  assert.equal(pkg.exports['.'].default, './lib/host/index.js')
  assert.equal(pkg.exports['.'].types, './lib/host/index.d.ts')
  assert.equal(pkg.exports['./client'], './lib/client.js')
  assert.deepEqual(pkg.exports['./typert'], {
    types: './lib/typert.host.d.ts',
    default: './lib/typert.host.js',
  })
  assert.deepEqual(pkg.exports['./remote'], {
    types: './lib/typert.remote-client.d.ts',
    default: './lib/typert.remote-client.js',
  })
  assert.equal(pkg.exports['./types'].types, './lib/shared/remote-types.d.ts')
  assert.equal(pkg.exports['./icon'], './icon.svg')
  assert.equal(pkg.exports['./package.json'], './package.json')
  assert.equal(pkg.exports['./locale/*.json'], './locale/*.json')
})

test('published files cover runtime, Typert, client, locales, and icon', () => {
  const pkg = readJson('package.json')
  const files: string[] = pkg.files
  for (const needed of [
    'lib/host',
    'lib/shared',
    'lib/client.js',
    'lib/typert.host.js',
    'lib/typert.host.d.ts',
    'lib/typert.remote-client.js',
    'lib/typert.remote-client.d.ts',
    'lib/typert.remote-client.d.ts.map',
    'fork/ui-sidebar/lib',
    'fork/ui-layout/lib',
    'cordis.patch.yml',
    'locale/*.json',
    'icon.svg',
    'README.md',
  ]) {
    assert.ok(files.includes(needed), `files is missing ${needed}`)
  }
})

test('locale metadata and icon resources are present', () => {
  for (const locale of ['zh', 'en']) {
    const meta = readJson(`locale/${locale}.json`).meta
    assert.equal(meta.title, 'Matter Bots')
    assert.equal(typeof meta.description, 'string')
    assert.ok(meta.description.length > 0)
    assert.equal(meta.detail, undefined)
  }
  assert.equal(existsSync(join(root, 'icon.svg')), true)
  const icon = readFileSync(join(root, 'icon.svg'), 'utf8')
  assert.ok(icon.startsWith('<svg'))
  assert.ok(icon.includes('currentColor'))
})

test('Typert 0.4 generator and protocol are aligned in the package manifest', () => {
  const pkg = readJson('package.json')
  assert.equal(pkg.dependencies['@deepseek-ai/dsh-typert-protocol'], '0.4.0-rc.1')
  assert.equal(pkg.devDependencies['@deepseek-ai/dsh-typert-generator'], '0.4.0-rc.1')
  assert.equal(pkg.dependencies['@deepseek-ai/dsh-storage-domain'], '0.4.0-rc.1')
})
