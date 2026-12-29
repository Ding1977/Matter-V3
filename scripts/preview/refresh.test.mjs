import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  dshLaunch,
  parseArgs,
  parseBootEntries,
  prepareProfile,
  redactToken,
} from './refresh.mjs'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('redactToken hides one-time login tokens in logs', () => {
  assert.equal(
    redactToken('dsh web: http://127.0.0.1:1234/?token=abc_DEF-123 x'),
    'dsh web: http://127.0.0.1:1234/?token=<redacted> x',
  )
})

test('parseArgs defaults to origin/main and an independent preview directory', () => {
  const options = parseArgs([])
  assert.equal(options.ref, 'origin/main')
  assert.equal(options.profile, 'preview')
  assert.equal(options.port, 0)
  assert.equal(options.install, true)
  assert.equal(options.build, true)
  assert.match(options.dir, /matter-preview$/)
})

test('parseArgs reads flags and rejects invalid values', () => {
  const options = parseArgs(['--ref', 'origin/main', '--port', '53144', '--no-install', '--no-build', '--profile', 'p2'])
  assert.equal(options.port, 53144)
  assert.equal(options.install, false)
  assert.equal(options.build, false)
  assert.equal(options.profile, 'p2')
  assert.equal(parseArgs(['--help']).help, true)
})

test('parseBootEntries reads the entries array out of the boot script', () => {
  const html = `<script>globalThis["__DSH_BOOT__"] = {"rev":"r","entries":[{"id":"@matter/ui-matter","url":"plugins/??@matter/ui-matter/client.js&rev=1"}]};</script>`
  const entries = parseBootEntries(html)
  assert.ok(entries !== undefined)
  assert.deepEqual(entries.map(entry => entry.id), ['@matter/ui-matter'])
  assert.equal(parseBootEntries('<html></html>'), undefined)
})

test('dshLaunch runs a .js CLI entry under node and passes profile flags', () => {
  const launch = dshLaunch('/tmp/dsh-bots-rc1-cli/node_modules/.bin/dsh', 'preview', 0)
  assert.equal(launch.command, process.execPath)
  assert.match(launch.args[0], /@deepseek-ai\/dsh\/lib\/bin\.js$/)
  assert.deepEqual(launch.args.slice(1), ['preview', '--no-open', '--port', '0'])
})

test('prepareProfile writes an isolated preview profile with Matter bundles and links', () => {
  const root = mkdtempSync(join(tmpdir(), 'matter-preview-profile-'))
  try {
    const worktree = join(root, 'wt')
    const dshHome = join(root, 'dsh-home')
    const dirs = [
      'packages/client/ui-matter',
      'packages/client/client-data',
      'packages/client/ui-appearance',
      'packages/storage/storage-sqlite',
      ...['project', 'issue', 'document', 'identity', 'team', 'comment', 'realtime', 'references'].map(name => `packages/api/${name}-controller`),
    ]
    for (const dir of dirs) {
      const abs = join(worktree, dir)
      mkdirSync(abs, { recursive: true })
    }
    const profileDir = prepareProfile({ worktree, dshHome, profile: 'preview', matterUrl: 'http://127.0.0.1:9' })
    const pkg = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'))
    assert.deepEqual(pkg.dsh.profile.bundles, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@matter/ui-matter', '@matter/ui-appearance'])
    assert.equal(readFileSync(join(profileDir, 'cordis.yml'), 'utf8'), '[]\n')
    const patch = readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')
    assert.match(patch, /name: "@matter\/issue-controller\/host"/)
    assert.match(patch, /name: "@matter\/client-data"/)
    assert.match(patch, /url: http:\/\/127\.0\.0\.1:9/)
    assert.doesNotMatch(patch, /matter-ui-matter/)
    assert.doesNotMatch(patch, /name: "@matter\/ui-appearance"/)
    assert.match(patch, /id: ui-appearance\n  config:\n    theme: opencode:ayu/)
    for (const name of ['ui-matter', 'client-data', 'ui-appearance', 'issue-controller', 'storage-sqlite']) {
      const link = join(profileDir, 'node_modules/@matter', name)
      assert.equal(existsSync(link), true, name)
      assert.match(readlinkSync(link), new RegExp(name.replace('-', '.?') + '$'))
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
