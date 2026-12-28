import test from 'node:test'
import assert from 'node:assert/strict'
import { buildPasswordEntry, buildSinglePasswordImport, normalizePasswordOrigin, parsePasswordImportJson, PASSWORD_IMPORT_LIMIT } from '../src/client/models/passwords.ts'

test('password import normalizes http(s) origins and rejects other schemes', () => {
  assert.equal(normalizePasswordOrigin('https://example.com/some/path?q=1#x'), 'https://example.com')
  assert.equal(normalizePasswordOrigin(' http://localhost:3000/login '), 'http://localhost:3000')
  assert.equal(normalizePasswordOrigin(''), null)
  assert.equal(normalizePasswordOrigin('javascript:alert(1)'), null)
  assert.equal(normalizePasswordOrigin('file:///tmp/a.html'), null)
  assert.equal(normalizePasswordOrigin('not a url'), null)
})

test('password import validates one entry without leaking the password in errors', () => {
  const built = buildPasswordEntry({ origin: 'https://example.com/login', username: 'alice', password: '  s3cret  ', label: ' Work ' })
  assert.equal(built.ok, true)
  if (built.ok) {
    assert.deepEqual(built.entry, { origin: 'https://example.com', username: 'alice', password: '  s3cret  ', label: 'Work' })
    assert.equal(JSON.stringify(built.entry).includes('s3cret'), true)
  }
  const missingOrigin = buildPasswordEntry({ username: 'alice', password: 'secret-value' })
  assert.deepEqual(missingOrigin, { ok: false, code: 'missing_origin' })
  assert.equal(JSON.stringify(missingOrigin).includes('secret-value'), false)
  assert.deepEqual(buildPasswordEntry({ origin: 'ftp://example.com', username: 'alice', password: 'x' }), { ok: false, code: 'invalid_origin' })
  assert.deepEqual(buildPasswordEntry({ origin: 'https://example.com', username: ' ', password: 'x' }), { ok: false, code: 'missing_username' })
  assert.deepEqual(buildPasswordEntry({ origin: 'https://example.com', username: 'alice', password: '' }), { ok: false, code: 'missing_password' })
  const single = buildSinglePasswordImport({ origin: 'https://example.com/', username: 'alice', password: 'pw', label: '' })
  assert.deepEqual(single, { ok: true, entries: [{ origin: 'https://example.com', username: 'alice', password: 'pw' }] })
})

test('password import JSON accepts arrays, wrapped entries/passwords and one object', () => {
  const one = [{ origin: 'https://a.test/path', username: 'u', password: 'p1', extra: 'ignored' }]
  const arrayResult = parsePasswordImportJson(JSON.stringify(one))
  assert.equal(arrayResult.ok, true)
  if (arrayResult.ok) assert.deepEqual(arrayResult.entries, [{ origin: 'https://a.test', username: 'u', password: 'p1' }])
  const wrapped = parsePasswordImportJson(JSON.stringify({ entries: [{ url: 'http://b.test:8080/', username: 'v', password: 'p2', label: 'L' }] }))
  assert.equal(wrapped.ok, true)
  if (wrapped.ok) assert.deepEqual(wrapped.entries, [{ origin: 'http://b.test:8080', username: 'v', password: 'p2', label: 'L' }])
  const passwords = parsePasswordImportJson(JSON.stringify({ passwords: [{ origin: 'https://c.test', username: 'w', password: 'p3' }] }))
  assert.equal(passwords.ok, true)
  if (passwords.ok) assert.equal(passwords.entries.length, 1)
  const singleObject = parsePasswordImportJson(JSON.stringify({ origin: 'https://d.test', username: 'z', password: 'p4' }))
  assert.equal(singleObject.ok, true)
  if (singleObject.ok) assert.equal(singleObject.entries[0]?.origin, 'https://d.test')
})

test('password import JSON reports invalid/empty/too many/bad entries with stable codes', () => {
  assert.deepEqual(parsePasswordImportJson('{bad'), { ok: false, code: 'invalid_json' })
  assert.deepEqual(parsePasswordImportJson('[]'), { ok: false, code: 'empty' })
  assert.deepEqual(parsePasswordImportJson('{"entries":[]}'), { ok: false, code: 'empty' })
  assert.deepEqual(parsePasswordImportJson('123'), { ok: false, code: 'empty' })
  assert.deepEqual(parsePasswordImportJson('[null]'), { ok: false, code: 'empty' })
  assert.deepEqual(parsePasswordImportJson(JSON.stringify(Array.from({ length: PASSWORD_IMPORT_LIMIT + 1 }, () => ({ origin: 'https://a.test', username: 'u', password: 'p' })))), { ok: false, code: 'too_many' })
  assert.deepEqual(parsePasswordImportJson(JSON.stringify([{ origin: 'https://a.test', username: 'u' }])), { ok: false, code: 'missing_password' })
  assert.deepEqual(parsePasswordImportJson(JSON.stringify([{ origin: 'file:///x', username: 'u', password: 'p' }])), { ok: false, code: 'invalid_origin' })
})
