import test from 'node:test'
import assert from 'node:assert/strict'
import { DATA_IMPORT_TYPES, summarizeDataImport } from '../src/client/models/data-import.ts'

test('data import summary normalizes upstream result, stored counts, warnings and per-source results', () => {
  const summary = summarizeDataImport({
    dataTypes: ['history'],
    imported: { history: 3, cookies: -1, passwords: 'x', extensions: 0 },
    stored: { history: 2 },
    entries: [{ url: 'https://secret.test', title: 'Hidden', visitedAt: 1 }],
    warnings: [
      { code: 'browser_import_encrypted_store', message: 'encrypted', dataType: 'cookies' },
      { code: '', message: 'ignored' },
      null,
    ],
    results: [
      { family: 'chrome', profileName: 'Default', dataType: 'history', status: 'imported', count: 3 },
      { family: 'safari', profileName: 'Default', dataType: 'history', status: 'unavailable', count: 0, reason: 'TCC' },
      { bad: true },
    ],
  })
  assert.deepEqual(summary.imported, { history: 3, cookies: 0, passwords: 0, extensions: 0 })
  assert.equal(summary.storedHistory, 2)
  assert.deepEqual(summary.warnings, [{ code: 'browser_import_encrypted_store', message: 'encrypted', dataType: 'cookies' }])
  assert.deepEqual(summary.results, [
    { family: 'chrome', profileName: 'Default', dataType: 'history', status: 'imported', count: 3, reason: '' },
    { family: 'safari', profileName: 'Default', dataType: 'history', status: 'unavailable', count: 0, reason: 'TCC' },
  ])
  assert.equal('entries' in summary, false)
  assert.deepEqual(DATA_IMPORT_TYPES, ['history', 'cookies', 'passwords', 'extensions'])
  assert.deepEqual(summarizeDataImport(null), { imported: { history: 0, cookies: 0, passwords: 0, extensions: 0 }, storedHistory: 0, warnings: [], results: [] })
})
