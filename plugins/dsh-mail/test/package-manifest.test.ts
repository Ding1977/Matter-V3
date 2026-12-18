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
