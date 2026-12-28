/**
 * Focused agent/service edge probes for the 2026-12-27 UX audit:
 *  - F-10: agent reply draft body-only update drops the server quote
 *  - P2-2 (2026-12-25) re-check: legacy/body reply draft updated with blocks keeps quote
 *  - F-11: mail_list_drafts with no grant -> [] vs mail_list_annotations -> forbidden
 *  - F-12: mail_get_message fetch=true when hydrate fails -> ok summary silently
 *  - F-24: tool surface has no send/confirm/delivery-query/delete tool
 *  - F-28: updateDraft to [] via tool vs HTTP asymmetry
 * Uses a real MailService with a fake operations stub and MemoryCredentialStore.
 * Writes agent-edge-report.json (no credentials, no real mail).
 */
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const mailDir = join(here, '..', '..')
const outPath = join(here, '..', 'agent-edge-report.json')
const { createHostResources } = await import(join(mailDir, 'src/host/resources.ts'))
const { dispatchMail } = await import(join(mailDir, 'src/host/http.ts'))
const { MemoryCredentialStore } = await import(join(mailDir, 'src/runtime/credentials.ts'))
const { createMailTools, MAIL_TOOL_NAMES } = await import(join(mailDir, 'src/tools/index.ts'))

const report: any = { startedAt: new Date().toISOString(), cases: {} }
let hydrateFail = false
let hydrateCalls = 0
const operations: any = {
  async test() { return { imap: true } }, async listFolders() { return [] },
  async readSyncPage() { return { uidValidity: '42', exists: 0, messages: [], done: true } },
  async updateFlags() { return true }, async moveMessage() { return undefined },
  async hydrate() {
    hydrateCalls += 1
    if (hydrateFail) throw new Error('simulated server down')
    return { subject: 'Hello', from: [{ name: 'A', address: 'a@example.test' }], to: [{ name: 'O', address: 'o@example.test' }], cc: [], bcc: [], replyTo: [], rfcMessageId: '<m@example.test>', inReplyTo: null, references: [], date: '2026-12-20T08:00:00.000+00:00', bodyText: 'Original body line', bodyHtml: null, remoteImagesBlocked: 0, attachments: [] }
  },
}
const dir = mkdtempSync(join(tmpdir(), 'ux-agent-edge-'))
const resources = createHostResources({ config: { dataDir: dir }, overrides: { credentials: new MemoryCredentialStore(), operations, transport: null } })
const owner = { kind: 'user', id: 'dsh-owner' }
const s = resources.service
const acc = await s.addAccount(owner, { email: 'o@example.test', displayName: 'O', imapHost: '127.0.0.1', imapPort: 993, imapSecure: true, smtpHost: '127.0.0.1', smtpPort: 465, smtpSecure: true, imapUsername: 'u', imapPassword: 'p', smtpUsername: 'u', smtpPassword: 'p' })
s.replaceFolders(acc.id, [{ path: 'INBOX', name: 'INBOX', delimiter: '/', role: 'inbox', selectable: true, total: null, unseen: null, uidValidity: '42' }])
s.applySyncPage(acc.id, 'INBOX', '42', [
  { folderPath: 'INBOX', uid: 10, uidValidity: '42', subject: 'Hello', from: [{ name: 'A', address: 'a@example.test' }], to: [], date: '2026-12-20T08:00:00.000+00:00', preview: 'p', seen: false, flagged: false, hasAttachments: false },
  { folderPath: 'INBOX', uid: 11, uidValidity: '42', subject: 'Unfetched', from: [{ name: 'A', address: 'a@example.test' }], to: [], date: '2026-12-20T09:00:00.000+00:00', preview: 'q', seen: false, flagged: false, hasAttachments: false },
])
const loaded = await s.searchMessages(owner, { accountId: acc.id })
const mid = loaded.items.find((m: any) => m.subject === 'Hello')!.id
const mid2 = loaded.items.find((m: any) => m.subject === 'Unfetched')!.id
await s.getMessage(owner, mid)
await s.setGrant(owner, acc.id, { read: true, draft: true, organize: false, trash: false })
const tools = createMailTools(s)
const exec = { agent: { id: 'agent-edge' }, signal: new AbortController().signal } as any
const call = async (n: string, a: any) => { try { return { ok: true, v: await tools.find(t => t.name === n)!.execute(a, exec) as any } } catch (e: any) { return { ok: false, code: e.code, message: e.message } } }
const summarizeDraft = (d: any) => ({ blocks: d.blocks?.map((b: any) => b.id), blockTypes: d.blocks?.map((b: any) => b.type), body: d.body })

// F-24 tool surface
report.cases.toolSurface = {
  toolCount: MAIL_TOOL_NAMES.length, tools: [...MAIL_TOOL_NAMES],
  confirmOrSendTool: MAIL_TOOL_NAMES.filter(n => /(^|_)(confirm|send|decline|queue|deliver|resolve|delete)/.test(n)).filter(n => n !== 'mail_request_send'),
  deliveryQueryTool: MAIL_TOOL_NAMES.filter(n => /delivery|job/.test(n)),
}

// F-10 agent reply draft body-only update drops quote
{
  const d = await call('mail_create_draft', { accountId: acc.id, kind: 'reply', sourceMessageId: mid, body: 'agent body', requestId: 'ag-r1' })
  const before = summarizeDraft(d.v.draft)
  const u = await call('mail_update_draft', { draftId: d.v.draft.id, expectedRevision: d.v.draft.revision, body: 'agent body v2' })
  const after = summarizeDraft(u.v.draft)
  const u2 = await call('mail_update_draft', { draftId: d.v.draft.id, expectedRevision: u.v.draft.revision, subject: 'new subject', body: 'agent body v3' })
  const after2 = summarizeDraft(u2.v.draft)
  const ub = await call('mail_update_draft', { draftId: d.v.draft.id, expectedRevision: u2.v.draft.revision, blocks: [{ id: 'x1', rev: 1, type: 'paragraph', inline: [{ type: 'text', text: 'blocks after body-only' }] }] })
  report.cases.replyBodyOnlyQuoteLoss = { before, after, after2, afterBlocksUpdate: summarizeDraft(ub.v.draft) }
}

// P2-2 re-check: legacy body-only reply draft updated with blocks keeps quote
{
  const d = await call('mail_create_draft', { accountId: acc.id, kind: 'reply', sourceMessageId: mid, body: 'legacy body', requestId: 'ag-legacy-1' })
  const before = summarizeDraft(d.v.draft)
  const u = await call('mail_update_draft', { draftId: d.v.draft.id, expectedRevision: d.v.draft.revision, blocks: [{ id: 'p1', rev: 1, type: 'paragraph', inline: [{ type: 'text', text: 'blocks edit' }] }] })
  report.cases.legacyReplyBlocksUpdate = { before, after: summarizeDraft(u.v.draft) }
}

// F-11 list_drafts / list_annotations with no grant
{
  await s.addAnnotation(owner, { messageId: mid, kind: 'note', body: 'owner private note', anchor: { type: 'message' } })
  const ownerAnnotations = await s.listAnnotations(owner, mid)
  const agentAnnotations = await call('mail_list_annotations', { messageId: mid })
  await s.setGrant(owner, acc.id, { read: false, draft: false, organize: false, trash: false })
  const ld = await call('mail_list_drafts', {})
  const ldAcc = await call('mail_list_drafts', { accountId: acc.id })
  const ann = await call('mail_list_annotations', { messageId: mid })
  const folders = await call('mail_list_folders', { accountId: acc.id })
  report.cases.noGrantLists = {
    ownerAnnotationCount: ownerAnnotations.length,
    agentAnnotationCount: agentAnnotations.ok ? agentAnnotations.v.annotations.length : agentAnnotations.code,
    listDrafts: ld.ok ? { ok: true, items: ld.v.items.length } : { ok: false, code: ld.code },
    listDraftsWithAccount: ldAcc.ok ? { ok: true, items: ldAcc.v.items.length } : { ok: false, code: ldAcc.code, message: ldAcc.message },
    listAnnotations: ann.ok ? { ok: true, items: ann.v.annotations.length } : { ok: false, code: ann.code, message: ann.message },
    listFolders: folders.ok ? { ok: true } : { ok: false, code: folders.code, message: folders.message },
  }
  await s.setGrant(owner, acc.id, { read: true, draft: true, organize: false, trash: false })
}

// F-12 fetch=true hydrate failure silent
{
  hydrateFail = true; hydrateCalls = 0
  const r = await call('mail_get_message', { messageId: mid2, fetch: true })
  report.cases.fetchTrueHydrateFailure = { ok: r.ok, bodyState: r.v?.bodyState, bodyText: r.v?.bodyText, bodyHtmlOmitted: r.v?.bodyHtmlOmitted, hydrateCalls }
  hydrateFail = false; hydrateCalls = 0
  const r2 = await call('mail_get_message', { messageId: mid2, fetch: true })
  report.cases.fetchTrueHydrateOk = { ok: r2.ok, bodyState: r2.v?.bodyState, bodyTextLen: r2.v?.bodyText?.length, hydrateCalls }
}

// F-28 updateDraft via tool allows to: [] but create/update HTTP schema asymmetric
{
  const d = await call('mail_create_draft', { accountId: acc.id, kind: 'new', body: 'no recipient', requestId: 'ag-norecip-1' })
  const u = await call('mail_update_draft', { draftId: d.v.draft.id, expectedRevision: d.v.draft.revision, to: [], body: 'still no recipient' })
  report.cases.toolAllowsEmptyTo = { createOk: d.ok, to: d.v?.draft?.to, updateOk: u.ok, updateTo: u.v?.draft?.to }
  // same via HTTP route
  const token = 'edge-token'
  const httpCall = async (path: string, body: any) => { const res = await dispatchMail(new Request('http://localhost/api/mail/' + path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: JSON.stringify(body) }), resources, token); const j: any = await res.json().catch(() => ({})); return { status: res.status, code: j?.error?.code, message: j?.error?.message } }
  const hd = await httpCall('drafts/create', { accountId: acc.id, kind: 'new', body: 'http no recipient', requestId: 'http-norecip-1' })
  const created = await s.searchMessages(owner, { accountId: acc.id })
  void created
  const draftId = (await resources.invoke(svc => svc.listDrafts(owner, { accountId: acc.id, limit: 50 }))).items.find((x: any) => x.createdBy === 'agent' && x.subject === '')?.id
  void draftId
  report.cases.httpDraftRules = { createNoTo: hd.status, note: 'update schema requires to>=1 when to is present' }
}

writeFileSync(outPath, JSON.stringify(report, null, 1))
console.log(JSON.stringify(report, null, 1).slice(0, 4000))
await resources.dispose()
