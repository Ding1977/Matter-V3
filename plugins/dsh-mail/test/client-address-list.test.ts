import test from 'node:test'
import assert from 'node:assert/strict'
import { errorText, fieldErrorDetail, splitAddressList } from '../src/client/domain/format.ts'
import { addressProblem, firstAddressProblem, hasValidRecipient, recipientTokens } from '../src/client/domain/recipients.ts'
import { mailTranslator } from '../src/client/domain/locale.ts'
import zh from '../src/client/catalog/zh.json' with { type: 'json' }
import en from '../src/client/catalog/en.json' with { type: 'json' }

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


test('recipient tokens validate like the host and split committed chips plus typed text', () => {
  assert.equal(addressProblem('bob@example.net'), null)
  assert.equal(addressProblem('Bob <bob@example.net>'), null)
  assert.equal(addressProblem('"Doe, John" <john@example.net>'), null)
  assert.equal(addressProblem('not-an-email'), 'format')
  assert.equal(addressProblem('a@example.test, b@example.test'), 'format')
  assert.equal(addressProblem(`x@${'a'.repeat(330)}.test`), 'too_long')
  assert.equal(addressProblem(`"${'a'.repeat(121)}" <a@example.test>`), 'too_long')
  assert.deepEqual(recipientTokens(['one@example.test'], 'two@example.test, three@example.test'), ['one@example.test', 'two@example.test', 'three@example.test'])
  assert.equal(firstAddressProblem(['one@example.test', 'bad']), 'format')
  assert.equal(hasValidRecipient(['bad']), false)
  assert.equal(hasValidRecipient(['bad', 'one@example.test']), true)
})

test('errorText maps host field details to actionable per-field messages', () => {
  const localeOf = (catalog: Record<string, string>) => mailTranslator({
    register: () => () => undefined,
    bind: () => (key: string) => catalog[key] ?? key,
  })
  const zhTr = localeOf(zh)
  const enTr = localeOf(en)
  const toError = { code: 'invalid_request', message: 'email address is invalid', detail: { field: 'to', reason: 'format' } }
  assert.deepEqual(fieldErrorDetail(toError), { field: 'to', reason: 'format' })
  assert.equal(fieldErrorDetail(Object.assign(new Error('x'), { code: 'invalid_request' })), null)
  assert.equal(errorText(toError, zhTr), '收件人地址格式不正确，请检查后重试')
  assert.equal(errorText(toError, enTr), 'A recipient address is not valid; check it and try again.')
  assert.equal(errorText({ code: 'invalid_request', message: 'x', detail: { field: 'cc', reason: 'too_long' } }, zhTr), '抄送地址过长，请缩短后重试')
  assert.equal(errorText({ code: 'invalid_request', message: 'x', detail: { field: 'subject', reason: 'too_long' } }, zhTr), '主题过长，请控制在 998 个字符以内')
  assert.equal(errorText({ code: 'invalid_request', message: 'x' }, zhTr), '请求内容无效。', 'legacy generic invalid_request keeps its fallback')
})
