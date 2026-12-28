import test from 'node:test'
import assert from 'node:assert/strict'
import { hasExtensionPermissions, summarizeExtensionPermissions } from '../src/client/models/extensions.ts'

test('extension permission summaries normalize arrays, drop non-strings and dedupe', () => {
  const summary = summarizeExtensionPermissions({
    permissions: ['storage', 'tabs', 42, ' storage ', 'storage', ''],
    hostPermissions: ['https://example.com/*', null],
    optionalPermissions: 'not-an-array',
  })
  assert.deepEqual(summary.permissions, ['storage', 'tabs'])
  assert.deepEqual(summary.hostPermissions, ['https://example.com/*'])
  assert.deepEqual(summary.optionalPermissions, [])
  assert.equal(hasExtensionPermissions(summary), true)
  assert.equal(hasExtensionPermissions(summarizeExtensionPermissions({})), false)
  const oversized = summarizeExtensionPermissions({ permissions: Array.from({ length: 300 }, (_, i) => `p${String(i)}`) })
  assert.equal(oversized.permissions.length, 256)
  const long = summarizeExtensionPermissions({ permissions: ['x'.repeat(513)] })
  assert.deepEqual(long.permissions, [])
})
