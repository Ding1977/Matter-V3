import test from 'node:test'
import assert from 'node:assert/strict'
import { splitAddressList } from '../src/client/domain/format.ts'

test('draft address list keeps a named mailbox together when it is saved as JSON strings', () => {
  assert.deepEqual(splitAddressList('林知秋 <lin@example.test>'), ['林知秋 <lin@example.test>'])
  assert.deepEqual(splitAddressList('Dylan <dylan@example.test>, 林知秋 <lin@example.test>; ops@example.test'), [
    'Dylan <dylan@example.test>', '林知秋 <lin@example.test>', 'ops@example.test',
  ])
})

test('draft address list preserves commas, whitespace and quotes inside display names', () => {
  assert.deepEqual(splitAddressList('"Doe, John" <john@example.test>, "林 知秋" <lin@example.test>'), ['"Doe, John" <john@example.test>', '"林 知秋" <lin@example.test>'])
  assert.deepEqual(splitAddressList('Doe, John <john@example.test>\n林知秋 <lin@example.test>\r\nops@example.test'), ['Doe', 'John <john@example.test>', '林知秋 <lin@example.test>', 'ops@example.test'])
})

test('draft address list keeps legacy bare-address entry and surfaces malformed input for host validation', () => {
  assert.deepEqual(splitAddressList('one@example.test two@example.test'), ['one@example.test', 'two@example.test'])
  assert.deepEqual(splitAddressList(''), [])
  assert.deepEqual(splitAddressList(' , ; '), [])
  assert.deepEqual(splitAddressList('broken <two@example.test>'), ['broken <two@example.test>'])
  assert.deepEqual(splitAddressList('"unterminated <one@example.test>, two@example.test'), ['"unterminated <one@example.test>, two@example.test'])
})
