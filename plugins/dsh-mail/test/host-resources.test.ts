import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CredentialRecordAdapter } from '../src/host/credentials.ts'
import { createHostResources } from '../src/host/resources.ts'
import { MailError } from '../src/domain/errors.ts'
import { MemoryCredentialStore } from '../src/runtime/credentials.ts'
import { credentialKey, type CredentialRecord } from '@deepseek-ai/dsh-credentials'
import type { AccountSecrets } from '../src/domain/types.ts'

const accountId = '0123456789abcdef0123456789abcde1'
const secrets: AccountSecrets = { imapUsername: 'imap-user', imapPassword: 'imap-secret-probe', smtpUsername: 'smtp-user', smtpPassword: 'smtp-secret-probe' }

class FakeRecordProvider {
  readonly calls: string[] = []
  readonly records = new Map<string, CredentialRecord>()
  failRead = false
  failWrite = false
  failDelete = false
  mutate: ((current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>) | null = null

  async readRecord(key: ReturnType<typeof credentialKey>): Promise<CredentialRecord | undefined> {
    this.calls.push('read'); if (this.failRead) throw new Error('provider failed with protocol-secret-probe')
    return this.records.get(String(key))
  }
  async modifyRecord(key: ReturnType<typeof credentialKey>, mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>): Promise<CredentialRecord | undefined> {
    this.calls.push('modify'); if (this.failWrite) throw new Error('provider failed with protocol-secret-probe')
    if (this.mutate) return this.mutate(await this.readRecord(key))
    const updated = await mutate(this.records.get(String(key)))
    if (updated === undefined) this.records.delete(String(key)); else this.records.set(String(key), updated)
    return updated
  }
  async deleteRecord(key: ReturnType<typeof credentialKey>): Promise<void> {
    this.calls.push('delete'); if (this.failDelete) throw new Error('provider failed with protocol-secret-probe')
    this.records.delete(String(key))
  }
}


test('host credential adapter uses only record operations, stores one opaque grant and never exposes secret material', async t => {
  const fake = new FakeRecordProvider()
  const adapter = new CredentialRecordAdapter(fake)
  await adapter.set(accountId, secrets)
  const key = credentialKey('dsh-mail', `acct-${accountId}`)
  assert.deepEqual(fake.calls, ['modify'])
  const record = fake.records.get(String(key))!
  assert.equal(record.kind, 'grant'); assert.deepEqual(record.kind === 'grant' ? record.payload : null, secrets)
  assert.equal(JSON.stringify(record).includes(JSON.stringify(secrets)), true, 'the provider, not a file, owns the protected record')
  assert.deepEqual((await adapter.get(accountId)), secrets)
  assert.deepEqual(fake.calls, ['modify', 'read'])
  await adapter.set(accountId, { ...secrets, smtpPassword: 'replacement' })
  assert.equal((await adapter.get(accountId)).smtpPassword, 'replacement')
  assert.equal((await adapter.get(accountId)).imapPassword, secrets.imapPassword)
  await adapter.delete(accountId)
  assert.equal(fake.records.size, 0)
  await assert.rejects(adapter.get(accountId), error => error instanceof MailError && (error.code === 'unavailable' || error.code === 'capability_unavailable'))
  await adapter.set(accountId, secrets)
  assert.deepEqual(await adapter.get(accountId), secrets)
})

test('credential adapter fails closed for missing, malformed and failing providers without falling back to files', async t => {
  for (const bad of [undefined, null, {}, { readRecord() {}, modifyRecord() {} }, { deleteRecord() {} }]) {
    const adapter = new CredentialRecordAdapter(bad)
    await assert.rejects(adapter.get(accountId), error => error instanceof MailError && (error.code === 'unavailable' || error.code === 'capability_unavailable') && !error.message.includes('protocol-secret-probe'))
    await assert.rejects(adapter.set(accountId, secrets), error => error instanceof MailError && (error.code === 'unavailable' || error.code === 'capability_unavailable'))
    await assert.rejects(adapter.delete(accountId), error => error instanceof MailError && (error.code === 'unavailable' || error.code === 'capability_unavailable'))
  }
  const empty = new CredentialRecordAdapter({ readRecord() {}, modifyRecord() {}, deleteRecord() {} })
  await assert.rejects(empty.get(accountId), error => error instanceof MailError && error.code === 'unavailable')
  await assert.rejects(empty.set(accountId, secrets), MailError)
  const fake = new FakeRecordProvider()
  const adapter = new CredentialRecordAdapter(fake)
  for (const malformed of [undefined, { kind: 'grant', payload: null }, { kind: 'grant', payload: {} }, { kind: 'grant', payload: { ...secrets, smtpPassword: '' } }, { kind: 'token', payload: secrets }, { kind: 'grant', payload: { ...secrets, imapPassword: 42 } }]) {
    fake.records.set(String(credentialKey('dsh-mail', `acct-${accountId}`)), malformed as never)
    await assert.rejects(adapter.get(accountId), error => error instanceof MailError && (error.code === 'unavailable' || error.code === 'capability_unavailable') && !error.message.includes('provider'))
    await assert.rejects(adapter.get(accountId), (failure: unknown) => failure instanceof MailError && failure.code === 'unavailable' && !String(failure.message).includes('protocol-secret-probe'))
  }
  for (const bad of ['', '../evil', 'a'.repeat(33), 'A'.repeat(32), null]) {
    await assert.rejects(adapter.get(bad as never), error => error instanceof MailError && error.code === 'invalid_request')
    await assert.rejects(adapter.set(bad as never, secrets), error => error instanceof MailError && error.code === 'invalid_request')
    await assert.rejects(adapter.delete(bad as never), error => error instanceof MailError && error.code === 'invalid_request')
  }
  await assert.rejects(adapter.set(accountId, { ...secrets, smtpPassword: '' }), error => error instanceof MailError && error.code === 'unavailable')
  fake.failRead = true
  await assert.rejects(adapter.get(accountId), error => error instanceof MailError && (error.code === 'unavailable' || error.code === 'capability_unavailable') && !error.message.includes('protocol-secret-probe'))
  fake.failRead = false; fake.failWrite = true
  await assert.rejects(adapter.set(accountId, secrets), error => error instanceof MailError && (error.code === 'unavailable' || error.code === 'capability_unavailable') && !error.message.includes('protocol-secret-probe'))
  fake.failWrite = false; fake.failDelete = true
  await assert.rejects(adapter.delete(accountId), error => error instanceof MailError && (error.code === 'unavailable' || error.code === 'capability_unavailable') && !error.message.includes('protocol-secret-probe'))
  fake.failDelete = false; fake.failWrite = false
  fake.mutate = async () => undefined
  await assert.rejects(adapter.set(accountId, secrets), error => error instanceof MailError && (error.code === 'unavailable' || error.code === 'capability_unavailable'), 'provider returning no record is not a successful write')
  // Provider reads happen only when an operation needs them; constructing an adapter never touches credentials.
  const lazy = new FakeRecordProvider()
  new CredentialRecordAdapter(lazy)
  assert.deepEqual(lazy.calls, [])
})

test('host resources survive a restart using the same injected credential record and preserve account metadata', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mail-host-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const fake = new FakeRecordProvider()
  const make = () => createHostResources({ config: { dataDir: dir, ownerId: 'owner-host-test' }, credentialsProvider: fake, overrides: { operations: null, transport: null, mime: { compose: s => ({ rfcMessageId: '<restart@example.com>', raw: Buffer.from(s.body) }) } } })
  const first = make()
  const owner = { kind: 'user' as const, id: 'owner-host-test' }
  assert.deepEqual(await first.invoke(s => s.listAccounts(owner)), [])
  const account = await first.service.addAccount(owner, { email: 'host@example.com', displayName: 'Host', imapHost: 'imap.example.com', imapPort: 993, imapSecure: true, smtpHost: 'smtp.example.com', smtpPort: 465, smtpSecure: true, ...secrets })
  assert.deepEqual(fake.calls, ['modify'])
  await first.dispose()
  await first.dispose()
  assert.equal(existsSync(dir), true)
  await assert.rejects(first.invoke(s => s.listAccounts(owner)), MailError)
  const second = make()
  const accounts = await second.invoke(s => s.listAccounts(owner))
  assert.equal(accounts.length, 1); assert.equal(accounts[0]!.id, account.id); assert.equal(accounts[0]!.email, 'host@example.com')
  assert.equal(JSON.stringify(accounts).includes('smtp-secret-probe'), false)
  assert.equal(JSON.stringify(accounts).includes('imap-secret-probe'), false)
  await second.invoke(s => s.removeAccount(owner, account.id, true))
  assert.deepEqual(fake.calls, ['modify', 'delete'])
  assert.equal(fake.records.size, 0)
  await second.dispose()
})

test('resources drain an in-flight host call before closing storage, and disallow new calls while closing', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mail-host-drain-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const r = createHostResources({ config: { dataDir: dir }, credentialsProvider: new MemoryCredentialStore(), overrides: { operations: null, transport: null } })
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  let phase = 'start'; let seenAfterGate = false
  const active = r.invoke(async s => { phase = 'entered'; await gate; const a = await s.listAccounts(r.ownerActor()); if (phase === 'closing') seenAfterGate = true; return a })
  await new Promise<void>(resolve => { const check = () => { if (phase === 'entered') resolve(); else setImmediate(check) }; check() })
  let disposed = false
  const closing = r.dispose().then(() => { disposed = true })
  phase = 'closing'
  assert.equal(disposed, false)
  await assert.rejects(r.invoke(s => s.listAccounts(r.ownerActor())), MailError)
  release()
  assert.deepEqual(await active, [])
  await closing
  assert.equal(disposed, true); assert.equal(seenAfterGate, true)
})

test('resources reject malformed configuration before opening a store and never log secret input', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mail-host-bad-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const config of [{ dataDir: dir, ownerId: '' }, { dataDir: dir, ownerId: 'not a valid id' }, { dataDir: dir, maxRequestBytes: 100 }, { dataDir: dir, maxRequestBytes: 48 * 1024 * 1024 + 1 }, { dataDir: dir, maxRequestBytes: 1024.5 }]) {
    assert.throws(() => createHostResources({ config: config as never }), MailError)
  }
  assert.equal(existsSync(join(dir, 'mail.sqlite')), false)
  const missingProvider = createHostResources({ config: { dataDir: dir }, overrides: { operations: null, transport: null } })
  const owner = missingProvider.ownerActor()
  const failure = await missingProvider.invoke(s => s.addAccount(owner, { email: 'host@example.com', displayName: 'Host', imapHost: 'imap.example.com', imapPort: 993, imapSecure: true, smtpHost: 'smtp.example.com', smtpPort: 465, smtpSecure: true, ...secrets })).catch(error => error)
  assert.equal(failure instanceof MailError, true); assert.equal(failure.code, 'capability_unavailable')
  assert.equal(String(failure.message).includes('smtp-secret-probe'), false)
  await missingProvider.dispose()
})
