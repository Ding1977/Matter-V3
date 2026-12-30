import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addresses, splitAddressList, who } from '../src/client/domain/format.ts'
import { parseAddress, parseAddresses, parseSubject } from '../src/domain/validate.ts'
import { MailError } from '../src/domain/errors.ts'
import { MailService } from '../src/service/mail-service.ts'
import { MailStore, PrivateBlobStore } from '../src/storage/sqlite.ts'
import { MemoryCredentialStore } from '../src/runtime/credentials.ts'
import type { AccountInput, Actor, EmailAddress } from '../src/domain/types.ts'

const examples: EmailAddress[] = [
  { name: 'Doe, John', address: 'john@example.test' },
  { name: '林知秋', address: 'lin@example.test' },
  { name: '林 知秋', address: 'lin-space@example.test' },
  { name: 'Quoted "Nick"', address: 'nick@example.test' },
  { name: 'Back\\slash', address: 'slash@example.test' },
  { name: 'Semi;colon', address: 'semi@example.test' },
  { name: 'Tab\tName', address: 'tab@example.test' },
  { name: 'Comma, "quote" and \\slash;', address: 'mixed@example.test' },
  { name: '', address: 'plain@example.test' },
]

test('formatted mailboxes survive editing split and real address parsing, including quoted names', () => {
  for (const mailbox of examples) {
    const text = addresses([mailbox])
    assert.deepEqual(parseAddresses(splitAddressList(text), 'to'), [mailbox], text)
  }
  const combined = addresses(examples)
  assert.deepEqual(parseAddresses(splitAddressList(combined), 'to'), examples)
  assert.deepEqual(parseAddresses(splitAddressList(` ${combined}; ${combined}\n`), 'to'), [...examples, ...examples])
  for (const mailbox of examples) assert.equal(who(mailbox), addresses([mailbox]))
  assert.equal(addresses(['legacy@example.test', { name: '', address: 'plain@example.test' }]), 'legacy@example.test, plain@example.test')
})

test('quoted display-name parsing decodes pairs and rejects malformed quoting without dropping characters', () => {
  assert.deepEqual(parseAddress('"Doe, John" <john@example.test>'), { name: 'Doe, John', address: 'john@example.test' })
  assert.deepEqual(parseAddress('"Quote \\" and \\\\" <Q@Example.test>'), { name: 'Quote " and \\', address: 'q@example.test' })
  assert.deepEqual(parseAddress('"  spaced name  " <spaced@example.test>'), { name: 'spaced name', address: 'spaced@example.test' })
  assert.deepEqual(parseAddress({ name: 'Back\\slash "raw"', address: 'raw@example.test' }), { name: 'Back\\slash "raw"', address: 'raw@example.test' })
  for (const invalid of ['"unterminated <a@example.test>', '"escaped end \\"', '"a"b" <a@example.test>', '"a\\" <a@example.test>', '"a" extra <a@example.test>', '"a" <bad>', '"a" <a@example.test> extra', 'a@example.test, b@example.test']) {
    assert.throws(() => parseAddress(invalid), (error: unknown) => error instanceof MailError && error.code === 'invalid_request', invalid)
  }
  assert.throws(() => parseAddress(`"${'a'.repeat(121)}" <a@example.test>`), (error: unknown) => error instanceof MailError && error.code === 'invalid_request')
  assert.equal(parseAddress(`"${'a'.repeat(120)}" <a@example.test>`).name.length, 120)
  assert.equal(parseAddress(`"${'\\a'.repeat(120)}" <a@example.test>`).name.length, 120)
  assert.throws(() => parseAddress(`"${'\\a'.repeat(121)}" <a@example.test>`), (error: unknown) => error instanceof MailError && error.code === 'invalid_request')
})

test('real draft creation and save preserve the display name after passing through client formatting', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mail-address-roundtrip-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = new MailStore(join(dir, 'mail.sqlite'))
  t.after(() => store.close())
  const service = new MailService({ store, credentials: new MemoryCredentialStore(), blobs: new PrivateBlobStore(join(dir, 'blobs')), transport: null, mime: { async compose() { throw new Error('draft-only test does not compose mail') } } })
  const user: Actor = { kind: 'user', id: 'dylan' }
  const input: AccountInput = { email: 'dylan@example.test', displayName: 'Dylan', imapHost: 'imap.example.test', imapPort: 993, imapSecure: true, smtpHost: 'smtp.example.test', smtpPort: 465, smtpSecure: true, imapUsername: 'private-fixture', imapPassword: 'private-fixture', smtpUsername: 'private-fixture', smtpPassword: 'private-fixture' }
  const account = await service.addAccount(user, input)
  await service.setGrant(user, account.id, { read: true, draft: true, organize: false, trash: false })
  const draft = await service.createDraft(user, { accountId: account.id, kind: 'new', to: examples, cc: [{ name: '抄送, 同行', address: 'copy@example.test' }], subject: '往返测试', body: '不发送', requestId: 'address-roundtrip-1' })
  assert.deepEqual(draft.to, examples)
  // Simulate reopening the saved draft, editing only the subject, and saving the form as-is.
  const reopened = await service.getDraft(user, draft.id)
  assert.deepEqual(reopened.to, examples)
  const updated = await service.updateDraft(user, { draftId: draft.id, expectedRevision: reopened.revision, to: splitAddressList(addresses(reopened.to)), cc: splitAddressList(addresses(reopened.cc)), subject: '编辑后保存', requestId: 'address-roundtrip-2' })
  assert.equal(updated.revision, 2)
  assert.deepEqual(updated.to, examples)
  assert.deepEqual(updated.cc, [{ name: '抄送, 同行', address: 'copy@example.test' }])
  const stored = await service.getDraft(user, draft.id)
  assert.deepEqual(stored.to, examples)
  assert.deepEqual(stored.cc, updated.cc)
  assert.equal(stored.subject, '编辑后保存')
})


test('address and subject validation carry structured field detail for the UI', () => {
  assert.throws(
    () => parseAddresses(['not-an-email'], 'to'),
    (error: unknown) => error instanceof MailError && error.code === 'invalid_request' && JSON.stringify(error.detail) === JSON.stringify({ field: 'to', reason: 'format' }),
  )
  assert.throws(
    () => parseAddresses([`${'a'.repeat(330)}@example.test`], 'cc'),
    (error: unknown) => error instanceof MailError && JSON.stringify(error.detail) === JSON.stringify({ field: 'cc', reason: 'too_long' }),
  )
  assert.throws(
    () => parseSubject('x'.repeat(999)),
    (error: unknown) => error instanceof MailError && JSON.stringify(error.detail) === JSON.stringify({ field: 'subject', reason: 'too_long' }),
  )
})
