import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MailStore, PrivateBlobStore } from '../src/storage/sqlite.ts'
import { MemoryCredentialStore } from '../src/runtime/credentials.ts'
import { MailService } from '../src/service/mail-service.ts'
import { MailError } from '../src/domain/errors.ts'
import { DeliveryConnectionError, DeliveryUncertainError } from '../src/protocol/delivery-errors.ts'
import type { AccountInput, AccountSecrets, Actor, DeliveryJobInternal, DeliveryReceipt } from '../src/domain/types.ts'

const owner: Actor = { kind: 'user', id: 'owner' }
const input: AccountInput = { email: 'owner@example.com', displayName: 'Owner', imapHost: 'imap.example.com', imapPort: 993, imapSecure: true, smtpHost: 'smtp.example.com', smtpPort: 465, smtpSecure: true, imapUsername: 'imap-user', imapPassword: 'imap-secret', smtpUsername: 'smtp-user', smtpPassword: 'smtp-secret' }

function setup(t: test.TestContext, deliver?: (job: DeliveryJobInternal, account: unknown, secrets: AccountSecrets) => Promise<DeliveryReceipt>, options: { now?: () => string; leaseMs?: number; file?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mail-delivery-'))
  const file = options.file ?? join(dir, 'mail.sqlite')
  const store = new MailStore(file)
  const credentials = new MemoryCredentialStore()
  const blobs = new PrivateBlobStore(join(dir, 'blobs'))
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  const mount = (next?: typeof deliver) => new MailService({ store, credentials, blobs, transport: next ? { deliver: next } : null, ...(options.leaseMs === undefined ? {} : { deliveryLeaseMs: options.leaseMs }), ...(options.now ? { now: options.now } : {}), mime: { compose: (snapshot, account) => ({ rfcMessageId: `<${snapshot.draftId}@example.com>`, raw: Buffer.from(`From: ${account.email}\r\nSubject: ${snapshot.subject}\r\n\r\n${snapshot.body}`) }) } })
  return { dir, store, credentials, blobs, service: mount(deliver), mount }
}
async function ready(t: test.TestContext, deliver?: Parameters<typeof setup>[1], options?: Parameters<typeof setup>[2]) {
  const env = setup(t, deliver, options)
  const account = await env.service.addAccount(owner, input)
  await env.service.setGrant(owner, account.id, { read: true, draft: true, organize: false, trash: false })
  env.service.replaceFolders(account.id, [{ path: 'Sent', name: 'Sent', delimiter: '/', role: 'sent', selectable: true }])
  return { ...env, account }
}
let jobSeq = 0
async function jobFor(env: Awaited<ReturnType<typeof ready>>, to = ['one@example.com', 'two@example.com', 'three@example.com'], writer: Actor = owner) {
  const draft = await env.service.createDraft(writer, { accountId: env.account.id, kind: 'new', to, subject: '冻结的邮件', body: '原始正文', requestId: `delivery-test-${++jobSeq}` })
  const req = await env.service.requestSend(writer, draft.id, 1)
  const con = await env.service.confirmSend(owner, req.id, 1, req.digest)
  return { draft, req: con, jobId: con.jobId as string }
}
function draftIdFor(env: Awaited<ReturnType<typeof ready>>, jobId: string): string {
  const id = env.store.get<{ draft_id: string }>('SELECT draft_id FROM send_requests WHERE job_id = ?', jobId)?.draft_id
  assert.ok(id)
  return id
}
const ok = async (job: DeliveryJobInternal): Promise<DeliveryReceipt> => ({ accepted: [...job.recipients], rejected: [] })

test('partial recipient receipts persist verified evidence; ambiguous and corrupt replies never report sent', async t => {
  let verdict: (job: DeliveryJobInternal) => Promise<unknown> = async (job): Promise<unknown> => ({ accepted: [job.recipients[0]!, job.recipients[2]!], rejected: [job.recipients[1]!] })
  let calls = 0
  const env = await ready(t, async job => { calls += 1; return await verdict(job) as DeliveryReceipt })
  const { jobId, req, draft } = await jobFor(env)
  const partial = await env.service.deliverJob(jobId)
  assert.equal(partial.status, 'partial'); assert.equal(partial.outcomeSource, 'smtp'); assert.equal(partial.errorCode, 'partial_delivery'); assert.equal(partial.attempts, 1)
  assert.deepEqual(partial.recipientResults, [{ address: 'one@example.com', status: 'accepted' }, { address: 'two@example.com', status: 'rejected' }, { address: 'three@example.com', status: 'accepted' }])
  assert.equal((await env.service.getSendRequest(owner, req.id)).status, 'partial'); assert.equal((await env.service.getDraft(owner, draft.id)).state, 'partial')
  assert.equal((await env.service.deliverQueue(owner)).length, 0); assert.equal((await env.service.deliverJob(jobId)).status, 'partial'); assert.equal(calls, 1)
  await assert.rejects(env.service.updateDraft(owner, { draftId: draft.id, expectedRevision: 1, subject: 'x' }), (e: unknown) => e instanceof MailError && e.code === 'revision_conflict')
  await assert.rejects(env.service.resolveUnknownDelivery(owner, jobId, 'sent'), (e: unknown) => e instanceof MailError && e.code === 'revision_conflict')
  // A second independent envelope for rejection of the outer recipient and acceptance of the middle one is accepted in canonical form.
  const { jobId: id2 } = await jobFor(env, ['four@example.com', 'five@example.com'])
  verdict = async job => ({ accepted: job.recipients.slice(1), rejected: [job.recipients[0]!] })
  const reverse = await env.service.deliverJob(id2)
  assert.equal(reverse.status, 'partial'); assert.deepEqual(reverse.recipientResults.map(r => r.status), ['rejected', 'accepted'])
  for (const bad of [
    async (job): Promise<DeliveryReceipt> => ({ accepted: [...job.recipients].reverse(), rejected: [] }),
    async (job): Promise<DeliveryReceipt> => ({ accepted: job.recipients.slice(0, 2), rejected: [job.recipients[1]!] }),
    async (job): Promise<DeliveryReceipt> => ({ accepted: [], rejected: [...job.recipients] }),
    async (): Promise<DeliveryReceipt> => ({ accepted: [], rejected: [] }),
    async (job): Promise<DeliveryReceipt> => Object.defineProperty({ accepted: job.recipients, rejected: [] }, 'unexpected', { enumerable: true, get() { throw new Error('secret') } }),
    async () => { throw new DeliveryUncertainError('final response lost', [frozenAt(0)]) },
  ] as Array<(job: DeliveryJobInternal) => Promise<DeliveryReceipt>>) {
    const { jobId: id, draft: d } = await jobFor(env, ['good@example.com', 'bad@example.com'])
    verdict = bad
    const uncertainThrow = bad.toString().includes('final response lost')
    const unknown = await env.service.deliverJob(id).catch((error: unknown) => error)
    if (uncertainThrow) assert.equal((unknown as { status?: string }).status, 'unknown')
    else assert.ok(unknown instanceof MailError && unknown.code === 'unavailable')
    const job = await env.service.getDeliveryJob(owner, id)
    assert.equal(job.status, 'unknown')
    const valid = job.outcomeSource === 'smtp' && job.errorCode === 'smtp_uncertain'
    assert.equal(valid, bad.toString().includes('final response lost'))
    assert.equal(job.recipientResults.length, valid ? 2 : 0)
    if (valid) assert.deepEqual(job.recipientResults, [{ address: 'good@example.com', status: 'rejected' }, { address: 'bad@example.com', status: 'uncertain' }])
    assert.ok(job.lastError); assert.equal(job.lastError?.includes('secret'), false)
    const before: number = calls
    assert.equal((await env.service.deliverJob(id)).status, 'unknown'); assert.equal((await env.service.deliverQueue(owner)).length, 0); assert.equal(calls, before)
    assert.equal((await env.service.getSendRequest(owner, job.sendRequestId)).status, 'unknown')
    const locked = await env.service.getDraft(owner, d.id)
    assert.equal(locked.state, 'open'); assert.equal(env.store.get<{ locked: number }>('SELECT locked FROM drafts WHERE id = ?', d.id)?.locked, 1)
    await assert.rejects(env.service.requestSend(owner, d.id, locked.revision), (e: unknown) => e instanceof MailError && e.code === 'revision_conflict')
    await assert.rejects(env.service.updateDraft(owner, { draftId: d.id, expectedRevision: locked.revision, subject: '不能覆盖未知投递' }), (e: unknown) => e instanceof MailError && e.code === 'revision_conflict')
  }
})
function frozenAt(index: number): string { return ['good@example.com', 'bad@example.com'][index]! }

test('proved pre-DATA failures retry the same frozen MIME; queue limits retries to network/auth only', async t => {
  const modes: Array<'network' | 'authentication' | 'connection' | 'rate_limited' | 'refused' | 'ok'> = []
  const raw: Buffer[] = []
  let verdict: (job: DeliveryJobInternal) => Promise<DeliveryReceipt> = async job => {
    const m = modes.shift()
    raw.push(job.raw)
    if (m === 'ok') return { accepted: [...job.recipients], rejected: [] }
    const e = new DeliveryConnectionError(m === 'refused' ? 'rejected' : m ?? 'network', 'smtp 535 secret')
    if (m === 'refused') e.receipt = { accepted: [], rejected: [...job.recipients].reverse() }
    throw e
  }
  const env = await ready(t, job => verdict(job))
  const { jobId, draft, req } = await jobFor(env)
  modes.push('network')
  const first = await env.service.deliverJob(jobId)
  assert.equal(first.status, 'failed'); assert.equal(first.outcomeSource, 'smtp'); assert.deepEqual(first.recipientResults.map(x => x.status), ['not_sent', 'not_sent', 'not_sent'])
  assert.equal(first.lastError?.includes('535'), false); assert.equal(env.store.get<{ locked: number }>('SELECT locked FROM drafts WHERE id = ?', draft.id)?.locked, 1)
  assert.equal((await env.service.getSendRequest(owner, req.id)).status, 'failed')
  modes.push('authentication', 'ok')
  const firstRetry = await env.service.deliverQueue(owner, 5)
  assert.equal(firstRetry.length, 1); assert.equal(firstRetry[0]?.status, 'failed'); assert.equal(firstRetry[0]?.attempts, 2); assert.equal(raw.length, 2)
  const retries = await env.service.deliverQueue(owner, 5)
  assert.equal(retries.length, 1); assert.equal(retries[0]?.status, 'sent'); assert.equal(retries[0]?.attempts, 3); assert.equal(raw.length, 3)
  assert.deepEqual(raw[0], raw[1]); assert.deepEqual(raw[1], raw[2])
  assert.equal(env.store.get<{ n: number }>('SELECT count(*) n FROM delivery_jobs')?.n, 1)
  for (const m of ['refused', 'connection', 'rate_limited'] as const) {
    const { jobId: id } = await jobFor(env, [`${m}@example.com`])
    modes.push(m)
    const failed = await env.service.deliverJob(id)
    assert.equal(failed.status, 'failed'); assert.equal(failed.errorCode, m === 'refused' ? 'rejected' : m)
    assert.equal(failed.recipientResults[0]?.status, m === 'refused' ? 'rejected' : 'not_sent')
    assert.equal((await env.service.deliverQueue(owner)).length, 0); await env.service.deliverJob(id)
    assert.equal((await env.service.deliverJob(id)).attempts, 1, `${m} is not retried automatically or by a bare replay`)
  }
  modes.length = 0
  const { jobId: unhandledId } = await jobFor(env, ['unhandled@example.com'])
  verdict = async () => { throw new Error('secret-unexpected') }
  const before = raw.length
  await assert.rejects(env.service.deliverJob(unhandledId), /secret-unexpected/)
  const after = await env.service.deliverJob(unhandledId)
  assert.equal(after.status, 'unknown'); assert.equal(after.outcomeSource, null); assert.equal(after.recipientResults.length, 0)
  assert.equal((await env.service.deliverQueue(owner)).length, 0); assert.equal(raw.length, before)
  // A live token must not be stolen by another caller looking at this persistent row.
  const older = env.mount(async job => ok(job))
  const fresh = await env.service.deliverJob(jobId); assert.equal(fresh.status, 'sent'); assert.equal((await older.deliverJob(jobId)).status, 'sent')
  const job2 = await jobFor(env, ['waiting@example.com'])
  const live = env.mount(ok)
  verdict = async job => {
    // A different page reads the same durable row while this page is awaiting the network.
    assert.equal((await live.getDeliveryJob(owner, job.id)).status, 'sending')
    const mid = await env.service.deliverJob(job.id)
    assert.equal(mid.status, 'sending')
    return { accepted: [...job.recipients], rejected: [] }
  }
  assert.equal((await env.service.deliverJob(job2.jobId)).status, 'sent')
  assert.equal((await live.deliverJob(job2.jobId)).status, 'sent')
})

test('claim expiry fences late success and failure, and never overwrites a durable terminal outcome', async t => {
  let now = '2026-12-16T10:00:00.000Z'
  let finish!: (error?: Error) => void
  let entered!: () => void
  let gate = new Promise<void>(resolve => { entered = resolve })
  let deliverCalls = 0
  const env = await ready(t, async job => {
    if (job.recipients.includes('db-write@example.com')) return { accepted: [...job.recipients], rejected: [] }
    deliverCalls += 1
    entered()
    await new Promise<void>((resolve, reject) => { finish = error => error === undefined ? resolve() : reject(error) })
    return { accepted: [...job.recipients], rejected: [] }
  }, { now: () => now, leaseMs: 60_000 })
  const { jobId } = await jobFor(env)
  const attempt = env.service.deliverJob(jobId)
  await gate
  const other = env.mount(ok)
  assert.equal((await other.deliverJob(jobId)).status, 'sending')
  now = '2026-12-16T10:01:00.000Z'
  const lateClaim = await other.deliverJob(jobId)
  assert.equal(lateClaim.status, 'unknown'); assert.equal(lateClaim.outcomeSource, null)
  assert.equal(lateClaim.recipientResults.length, 0); assert.equal(lateClaim.attempts, 1)
  finish()
  // The late sender reports only the durable fenced outcome, never a claimed success derived from its own receipt.
  const late = await attempt
  assert.equal(late.status, 'unknown'); assert.equal(late.outcomeSource, null); assert.deepEqual(late.recipientResults, [])
  assert.equal(deliverCalls, 1)
  const row = env.store.get<{ claim_token: string | null; claim_expires_at: number | null; outcome_source: string | null; evidence_version: number; recipient_results_json: string }>('SELECT * FROM delivery_jobs WHERE id = ?', jobId)!
  assert.equal(row.claim_token, null); assert.equal(row.claim_expires_at, null); assert.equal(row.outcome_source, null); assert.equal(row.evidence_version, 0); assert.ok(row.recipient_results_json.includes('uncertain')); assert.deepEqual((await env.service.getDeliveryJob(owner, jobId)).recipientResults, [])
  // An expired claim always becomes unknown, even if the stuck sender later gets an SMTP failure.
  const { jobId: job2 } = await jobFor(env, ['fence@example.com'])
  gate = new Promise<void>(resolve => { entered = resolve })
  const second = env.service.deliverJob(job2)
  await gate
  now = '2026-12-16T10:02:02.001Z'
  assert.equal((await other.deliverJob(job2)).status, 'unknown', 'owner page fences old claim')
  finish(new DeliveryConnectionError('network'))
  assert.equal((await second).status, 'unknown')
  assert.equal(env.store.get<{ outcome_source: string | null }>('SELECT outcome_source FROM delivery_jobs WHERE id = ?', job2)?.outcome_source, null)
  const failedView = await other.resolveUnknownDelivery(owner, jobId, 'failed')
  assert.equal(failedView.status, 'failed'); assert.equal((await other.resolveUnknownDelivery(owner, jobId, 'failed')).status, 'failed')
  // Recording a manual failure is terminal: neither an owner nor a late SMTP callback can rewrite it as success.
  await assert.rejects(env.service.resolveUnknownDelivery(owner, jobId, 'sent'), (e: unknown) => e instanceof MailError && e.code === 'revision_conflict')
  now = '2026-12-16T10:01:00.002Z'
  assert.equal((await env.service.getDeliveryJob(owner, job2)).status, 'unknown', 'a late callback on another job cannot change it')
  assert.equal(env.store.get<{ locked: number }>('SELECT locked FROM drafts WHERE id = ?', draftIdFor(env, job2))?.locked, 1)
  const terminal = env.store.get<{ id: string; status: string; outcome_source: string; recipient_results_json: string }>('SELECT * FROM delivery_jobs WHERE id = ?', jobId)!
  assert.equal(terminal.outcome_source, 'owner'); assert.equal(terminal.status, 'failed'); assert.deepEqual((await env.service.getDeliveryJob(owner, jobId)).recipientResults.map(r => r.status), ['uncertain', 'uncertain', 'uncertain'])
  // Owner can mark another unresolved job sent; its placeholders remain uncertain, not asserted acceptances.
  const { jobId: job5, draft: draft5 } = await jobFor(env, ['manual-sent@example.com'])
  env.store.run("UPDATE delivery_jobs SET status = 'unknown', attempts = 1, error_code = 'smtp_uncertain' WHERE id = ?", job5)
  const markedSent = await other.resolveUnknownDelivery(owner, job5, 'sent')
  assert.equal(markedSent.status, 'sent'); assert.equal((await other.getDraft(owner, draft5.id)).state, 'sent')
  assert.deepEqual((await other.getDeliveryJob(owner, job5)).recipientResults, [{ address: 'manual-sent@example.com', status: 'uncertain' }])
  assert.equal((await other.getDeliveryJob(owner, job5)).outcomeSource, 'owner'); assert.equal((await other.deliverJob(job5)).attempts, 1)
  // A stale persisted sending row without a lease expiry is not left pending forever.
  const { jobId: job3 } = await jobFor(env, ['legacy-token@example.com'])
  env.store.run("UPDATE delivery_jobs SET status = 'sending', attempts = 1, claim_token = 'old', claim_expires_at = NULL WHERE id = ?", job3)
  assert.equal((await other.deliverJob(job3)).status, 'unknown')
  // A failed persistence write is not reported as acceptance. The row still says sending; a later read fences it as unknown.
  const { jobId: job4 } = await jobFor(env, ['db-write@example.com'])
  now = '2026-12-16T10:01:00.500Z'
  env.store.run('CREATE TEMP TRIGGER dsh_mail_test_fail_outcome BEFORE UPDATE OF status ON delivery_jobs WHEN OLD.id = \'' + job4 + '\' AND NEW.status = \'sent\' BEGIN SELECT RAISE(ABORT, \'persistence-fault\'); END;')
  await assert.rejects(env.service.deliverJob(job4), /persistence-fault/)
  assert.equal(env.store.get<{ status: string; evidence_version: number }>('SELECT status, evidence_version FROM delivery_jobs WHERE id = ?', job4)?.status, 'sending', 'fault rolls back outcome but keeps claim')
  // With the lease still live, the sender on the same page clears only its in-memory transport guard in finally.
  // The durable claim remains owned until expiry; there is no receipt to reinterpret as acceptance.
  assert.equal((await env.service.getDeliveryJob(owner, job4)).status, 'sending')
  now = '2026-12-16T10:02:01.001Z'
  assert.equal((await other.deliverJob(job4)).status, 'unknown')

})
