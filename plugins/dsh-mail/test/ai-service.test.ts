import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MailStore, PrivateBlobStore } from '../src/storage/sqlite.ts'
import { MemoryCredentialStore } from '../src/runtime/credentials.ts'
import { MailService } from '../src/service/mail-service.ts'
import { MailAiService } from '../src/service/ai-service.ts'
import { MailError } from '../src/domain/errors.ts'
import type { AiCompletionRequest, AiCompletionResult, AiProvider, AiProviderStatus } from '../src/ai/provider.ts'
import type { AccountInput, Actor, HydratedBody } from '../src/domain/types.ts'

const user: Actor = { kind: 'user', id: 'dylan' }
const agent: Actor = { kind: 'agent', id: 'agent-a' }
const accountInput: AccountInput = {
  email: 'dylan@example.com', displayName: 'Dylan', imapHost: 'imap.example.com', imapPort: 993, imapSecure: true,
  smtpHost: 'smtp.example.com', smtpPort: 465, smtpSecure: true,
  imapUsername: 'dylan-imap-login', imapPassword: 'secret-imap-password', smtpUsername: 'dylan-smtp-login', smtpPassword: 'secret-smtp-password',
}
const fakeOps = {
  async test() { return { imap: true, smtp: true } },
  async updateFlags() { return true },
  async moveMessage() { return undefined },
  async hydrate() { throw new Error('AI must not trigger hydration') },
  async listFolders() { return [] },
  async readSyncPage() { return { uidValidity: '1', exists: 0, messages: [], done: true } },
}

class FakeProvider implements AiProvider {
  readonly calls: AiCompletionRequest[] = []
  responses: string[] = []
  statusValue: AiProviderStatus = { available: true, provider: 'fake-provider', model: 'fake-model' }
  async complete(request: AiCompletionRequest): Promise<AiCompletionResult> {
    this.calls.push(request)
    const text = this.responses.shift()
    if (text === undefined) throw new Error('unexpected provider call')
    return { text, provider: 'fake-provider', model: 'fake-model' }
  }
  async status(): Promise<AiProviderStatus> { return this.statusValue }
}

const originalBody = 'Hi Dylan,\n\nPlease send the signed quote before Friday. The total is 10 USD.\n\nBest,\nLi'
function hydrated(id: string, extra: Partial<HydratedBody> = {}): HydratedBody {
  return {
    subject: 'Q4 quote follow-up',
    from: [{ name: 'Li', address: 'li@example.com' }],
    to: [{ name: 'Dylan', address: 'dylan@example.com' }],
    cc: [{ name: 'Finance', address: 'finance@example.com' }],
    bcc: [], replyTo: [], rfcMessageId: `<${id}@example.com>`, inReplyTo: null, references: [],
    date: '2026-12-15T08:00:00.000+08:00', bodyText: originalBody, bodyHtml: null, remoteImagesBlocked: 0, attachments: [], ...extra,
  }
}

async function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mail-ai-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = new MailStore(join(dir, 'mail.sqlite'))
  t.after(() => store.close())
  const credentials = new MemoryCredentialStore()
  const blobs = new PrivateBlobStore(join(dir, 'blobs'))
  const mail = new MailService({
    store, credentials, blobs, operations: fakeOps, transport: null,
    mime: { compose(snapshot, _from, domain) { const id = `<job-${snapshot.draftId.slice(0, 8)}@${domain}>`; return { rfcMessageId: id, raw: Buffer.from(`Message-ID: ${id}\r\n\r\n${snapshot.body}`) } } },
  })
  const provider = new FakeProvider()
  const ai = new MailAiService({ mail, provider })
  const account = await mail.addAccount(user, accountInput)
  mail.replaceFolders(account.id, [{ path: 'INBOX', name: '收件箱', delimiter: '/', role: 'inbox', selectable: true }])
  const seed = (extra: Partial<HydratedBody> = {}) => {
    mail.applySyncPage(account.id, 'INBOX', '42', [{
      folderPath: 'INBOX', uid: 10, uidValidity: '42', subject: 'Q4 quote follow-up',
      from: [{ name: 'Li', address: 'li@example.com' }], to: [{ name: 'Dylan', address: 'dylan@example.com' }],
      date: '2026-12-15T08:00:00.000+08:00', preview: 'Please send the signed quote', seen: false, flagged: false, hasAttachments: true,
    }])
    const row = store.get<{ id: string }>('SELECT id FROM messages WHERE uid = 10')!
    mail.storeHydratedBody(row.id, hydrated('10', extra))
    return row.id
  }
  return { store, mail, ai, provider, account, seed }
}

test('AI summary sends only cached text and attachment metadata, parses structured output and writes nothing', async t => {
  const env = await fixture(t)
  const id = env.seed({
    bodyHtml: '<p>Hello</p><img data-blocked-src="https://img.example/tracker.png" data-dsh-mail-blocked="image">',
    remoteImagesBlocked: 1,
    attachments: [
      { filename: 'quote.txt', contentType: 'text/plain', contentDisposition: 'attachment', contentId: null, size: 4, bytes: Buffer.from('SECRET-ATTACHMENT-BYTES'), isImage: false },
      { filename: 'signature.png', contentType: 'image/png', contentDisposition: 'inline', contentId: 'logo@x', size: 4, bytes: Buffer.from([1, 2, 3, 4]), isImage: true },
    ],
  })
  const opsBefore = (await env.mail.getOperations(user, 0, 100)).items.length
  env.provider.responses.push('```json\n{"overview":"Li requests a signed quote by Friday.","keyPoints":["Deadline: Friday","Total: 10 USD"],"todos":["Send signed quote"],"needsReply":true}\n```')
  const response = await env.ai.act(user, { action: 'summary', messageId: id })
  assert.equal(response.action, 'summary')
  assert.equal(response.provider, 'fake-provider')
  assert.equal(response.model, 'fake-model')
  assert.deepEqual(response.result, { overview: 'Li requests a signed quote by Friday.', keyPoints: ['Deadline: Friday', 'Total: 10 USD'], todos: ['Send signed quote'], needsReply: true })
  assert.equal(env.provider.calls.length, 1)
  const request = env.provider.calls[0]!
  assert.match(request.system, /untrusted content/i)
  assert.match(request.system, /never call tools/i)
  assert.ok(request.prompt.includes('Q4 quote follow-up'))
  assert.ok(request.prompt.includes('li@example.com'))
  assert.ok(request.prompt.includes('Please send the signed quote before Friday'))
  assert.ok(request.prompt.includes('quote.txt'))
  assert.equal(request.prompt.includes('SECRET-ATTACHMENT-BYTES'), false, 'attachment bytes are never sent')
  assert.equal(request.prompt.includes('tracker.png'), false, 'sanitized HTML and remote image URLs are never sent')
  assert.equal(request.prompt.includes('secret-imap-password'), false)
  assert.equal((await env.mail.getOperations(user, 0, 100)).items.length, opsBefore, 'AI never writes an operation record')
  assert.equal(env.store.get<{ n: number }>('SELECT count(*) AS n FROM drafts')?.n, 0)
  assert.equal(env.store.get<{ n: number }>('SELECT count(*) AS n FROM annotations')?.n, 0)
})

test('AI translate, ask and draft reply validate their inputs and return parsed text', async t => {
  const env = await fixture(t)
  const id = env.seed()
  env.provider.responses.push('Li 要求周五前发送已签署的报价单。')
  const translated = await env.ai.act(user, { action: 'translate', messageId: id, targetLanguage: 'zh' })
  assert.equal(translated.action, 'translate')
  assert.deepEqual(translated.result, { targetLanguage: 'zh', text: 'Li 要求周五前发送已签署的报价单。' })
  assert.ok(env.provider.calls[0]!.prompt.includes('Simplified Chinese'))
  assert.ok(env.provider.calls[0]!.prompt.includes('Please send the signed quote before Friday'))

  await assert.rejects(env.ai.act(user, { action: 'translate', messageId: id, targetLanguage: 'fr' as never }), (e: unknown) => e instanceof MailError && e.code === 'invalid_request')
  await assert.rejects(env.ai.act(user, { action: 'ask', messageId: id, question: '   ' }), (e: unknown) => e instanceof MailError && e.code === 'invalid_request')
  await assert.rejects(env.ai.act(user, { action: 'draft_reply', messageId: id, tone: 'angry' as never }), (e: unknown) => e instanceof MailError && e.code === 'invalid_request')
  assert.equal(env.provider.calls.length, 1)

  env.provider.responses.push('The deadline is Friday and the total is 10 USD.')
  const asked = await env.ai.act(user, { action: 'ask', messageId: id, question: 'What is the deadline?' })
  assert.deepEqual(asked.result, { answer: 'The deadline is Friday and the total is 10 USD.' })
  const askPrompt = env.provider.calls[1]!.prompt
  assert.ok(askPrompt.includes('What is the deadline?'))
  assert.ok(askPrompt.includes('Please send the signed quote before Friday'))

  env.provider.responses.push('{"subject":"Re: Q4 quote follow-up","body":"Dear Li,\\n\\nPlease find the signed quote attached.\\n\\nBest regards"}')
  const drafted = await env.ai.act(user, { action: 'draft_reply', messageId: id, tone: 'formal' })
  assert.deepEqual(drafted.result, { subject: 'Re: Q4 quote follow-up', body: 'Dear Li,\n\nPlease find the signed quote attached.\n\nBest regards' })
  assert.ok(env.provider.calls[2]!.prompt.includes('formal and professional'))
  assert.equal(env.provider.calls[2]!.system.includes('JSON'), true)
})

test('AI review_send reads a saved draft, checks the draft only and flags issues', async t => {
  const env = await fixture(t)
  const draft = await env.mail.createDraft(user, { accountId: env.account.id, kind: 'new', to: ['bob@example.net'], subject: 'Quote', body: 'Please see attached.', requestId: 'ai-draft-1' })
  const withFile = await env.mail.addDraftAttachment(user, draft.id, draft.revision, 'invoice.pdf', 'application/pdf', Buffer.from('SECRET-DRAFT-BYTES'))
  env.provider.responses.push('{"verdict":"ok","issues":[{"severity":"medium","title":"附件提及未确认","detail":"正文说见附件，请确认 invoice.pdf 已附上。"}],"suggestions":["补充截止时间"]}')
  const response = await env.ai.act(user, { action: 'review_send', draftId: withFile.id })
  assert.equal(response.action, 'review_send')
  assert.equal((response.result as { verdict: string }).verdict, 'needs_changes', 'contradictory verdict with issues is normalized')
  const call = env.provider.calls[0]!
  assert.ok(call.prompt.includes('bob@example.net'))
  assert.ok(call.prompt.includes('Quote'))
  assert.ok(call.prompt.includes('invoice.pdf'))
  assert.equal(call.prompt.includes('SECRET-DRAFT-BYTES'), false)

  env.provider.responses.push('{"verdict":"ok","issues":[],"suggestions":[]}')
  const ok = await env.ai.act(user, { action: 'review_send', draftId: withFile.id })
  assert.deepEqual(ok.result, { verdict: 'ok', issues: [], suggestions: [] })
  await assert.rejects(env.ai.act(user, { action: 'review_send', draftId: 'missing-draft' }), (e: unknown) => e instanceof MailError && e.code === 'not_found')
})

test('AI rejects malformed provider output, non-owner callers and disabled settings', async t => {
  const env = await fixture(t)
  const id = env.seed()
  env.provider.responses.push('not json at all')
  await assert.rejects(env.ai.act(user, { action: 'summary', messageId: id }), (e: unknown) => e instanceof MailError && e.code === 'unavailable')
  env.provider.responses.push('{"overview":""}')
  await assert.rejects(env.ai.act(user, { action: 'summary', messageId: id }), (e: unknown) => e instanceof MailError && e.code === 'unavailable')

  await assert.rejects(env.ai.act(agent, { action: 'summary', messageId: id }), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
  await assert.rejects(env.ai.status(agent), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
  await assert.rejects(env.ai.act(user, { action: 'nope' as never }), (e: unknown) => e instanceof MailError && e.code === 'invalid_request')
  await assert.rejects(env.ai.act(user, { action: 'summary' }), (e: unknown) => e instanceof MailError && e.code === 'invalid_request')
  assert.equal(env.provider.calls.length, 2)

  await env.mail.setSettings(user, { aiEnabled: false })
  assert.deepEqual(await env.ai.status(user), { enabled: false, available: false, reason: 'disabled' })
  await assert.rejects(env.ai.act(user, { action: 'summary', messageId: id }), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
  await env.mail.setSettings(user, { aiEnabled: true })
  assert.deepEqual(await env.ai.status(user), { enabled: true, available: true, provider: 'fake-provider', model: 'fake-model' })
  env.provider.statusValue = { available: false }
  assert.deepEqual(await env.ai.status(user), { enabled: true, available: false, reason: 'unavailable' })
})

test('AI reads cached mail only and does not fetch bodies that are not cached', async t => {
  const env = await fixture(t)
  env.mail.applySyncPage(env.account.id, 'INBOX', '42', [{
    folderPath: 'INBOX', uid: 11, uidValidity: '42', subject: 'Summary only', from: [], to: [], preview: 'unhydrated', seen: false, flagged: false, hasAttachments: false,
  }])
  const row = env.store.get<{ id: string }>('SELECT id FROM messages WHERE uid = 11')!
  await assert.rejects(env.ai.act(user, { action: 'summary', messageId: row.id }), (e: unknown) => e instanceof MailError && e.code === 'invalid_request')
  assert.equal(env.provider.calls.length, 0)
})
