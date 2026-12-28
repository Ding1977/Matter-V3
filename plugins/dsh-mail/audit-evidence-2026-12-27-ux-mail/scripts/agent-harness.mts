/**
 * Agent-perspective harness for the 16 mail_* tools (audit 2026-12-27).
 *
 * Runs against a real MailService inside a disposable data dir and the
 * loopback mock IMAP/SMTP, with fake credentials in MemoryCredentialStore.
 * Each tool's execute() receives a real-shaped ToolRunContext ({agent, signal}).
 * Writes a JSON report with every call's outcome, error text, and size, plus
 * the findings observed by the "agent user" (what it saw, what it could not do).
 *
 * Usage: NODE_EXTRA_CA_CERTS=<ca.pem> MOCK_STATE=... MOCK_LOG=... MOCK_CONTROL=... node --import tsx scripts/agent-harness.mts
 * Env: AGENT_IMAP_PORT, AGENT_SMTP_PORT, AGENT_CA_PATH, AGENT_OUT
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const mailDir = join(here, '..', '..')
const outPath = process.env.AGENT_OUT ?? join(here, '..', 'agent-harness-report.json')
const work = mkdtempSync(join(tmpdir(), 'mailux-agent-'))
const stateFile = join(work, 'mock-state.json'), logFile = join(work, 'mock.log'), controlFile = join(work, 'mock-control.json')
writeFileSync(controlFile, '{}')

const child = spawn('node', [join(here, 'mock-servers.mjs')], {
  env: { ...process.env, MOCK_STATE: stateFile, MOCK_LOG: logFile, MOCK_CONTROL: controlFile, MOCK_USER: 'owner@example.test', MOCK_PASS: 'fake-mock-pass' },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let out = '', err = ''
child.stdout.on('data', c => { out += c.toString() })
child.stderr.on('data', c => { err += c.toString() })
for (let i = 0; i < 100 && !out.includes('"ready":true'); i++) await new Promise(r => setTimeout(r, 100))
if (!out.trim()) { console.error('mock did not start', err); process.exit(1) }
const info = JSON.parse(out.trim().split('\n')[0])
const caPath = join(work, 'ca.pem')
writeFileSync(caPath, Buffer.from(info.caPemBase64, 'base64'))
process.env.NODE_EXTRA_CA_CERTS = caPath
// NODE_EXTRA_CA_CERTS is read at startup; tls uses the default root store, so set via
// the plugin's SmtpTransport/ImapFlow ca option is not reachable from here. Relaunch self once with the CA env var if not set.
if (process.env.AGENT_CA_READY !== '1') {
  const { spawnSync } = await import('node:child_process')
  const r = spawnSync(process.execPath, ['--import', 'tsx', fileURLToPath(import.meta.url)], {
    env: { ...process.env, NODE_EXTRA_CA_CERTS: caPath, AGENT_CA_READY: '1', AGENT_IMAP_PORT: String(info.imapPort), AGENT_SMTP_PORT: String(info.smtpPort), AGENT_OUT: outPath },
    stdio: 'inherit',
  })
  try { child.kill('SIGTERM') } catch {}
  rmSync(work, { recursive: true, force: true })
  process.exit(r.status ?? 1)
}

const { createHostResources } = await import(join(mailDir, 'src/host/resources.ts'))
const { MemoryCredentialStore } = await import(join(mailDir, 'src/runtime/credentials.ts'))
const { createMailTools, MAIL_TOOL_NAMES } = await import(join(mailDir, 'src/tools/index.ts'))

const dataDir = mkdtempSync(join(tmpdir(), 'mailux-agent-data-'))
const credentials = new MemoryCredentialStore()
const resources = createHostResources({ config: { dataDir }, overrides: { credentials } })
const service = resources.service
const owner = { kind: 'user', id: 'dsh-owner' }
const IMAP = Number(process.env.AGENT_IMAP_PORT), SMTP = Number(process.env.AGENT_SMTP_PORT)

const report: any = {
  startedAt: new Date().toISOString(), toolNames: [], toolCount: 0,
  setup: {}, tools: [], errors: [], observations: [], typicalTask: {},
}
const ctxFor = id => ({ agent: { id }, signal: new AbortController().signal })
const tool = name => tools.find(t => t.name === name)
let tools: any[] = []

function textOf(result: any): string {
  if (typeof result === 'string') return result
  if (result && Array.isArray(result.content)) return result.content.map(c => c.text ?? '').join('')
  return JSON.stringify(result)
}
function sizeOf(value: unknown): number { return Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value)) }
function snippet(value: unknown, n = 400): string { const s = typeof value === 'string' ? value : JSON.stringify(value); return s.length > n ? s.slice(0, n) + `…(+${s.length - n})` : s }

async function call(name: string, args: any, agentId = 'agent-ui-1') {
  const entry: any = { tool: name, agent: agentId, args: Object.keys(args ?? {}) }
  const started = Date.now()
  try {
    const result = await tool(name).execute(args, ctxFor(agentId))
    const content = tool(name).output?.render ? tool(name).output.render(args, result) : result
    entry.ok = true
    entry.ms = Date.now() - started
    entry.resultBytes = sizeOf(result)
    entry.renderedBytes = sizeOf(content)
    entry.resultKeys = result && typeof result === 'object' ? Object.keys(result) : []
    entry.resultPreview = result && typeof result === 'object' ? summaryPreview(name, result) : snippet(result, 200)
    entry.rendered = snippet(content, 1600)
    report.tools.push(entry)
    return { ok: true, result, content }
  } catch (e: any) {
    entry.ok = false
    entry.ms = Date.now() - started
    entry.errorName = e?.name
    entry.errorCode = e?.code
    entry.errorMessage = e?.message
    entry.errorHttp = e?.httpStatus
    report.tools.push(entry)
    return { ok: false, error: e }
  }
}
function summaryPreview(name: string, value: any): any {
  if (name === 'mail_search_messages' || name === 'mail_list_accounts' || name === 'mail_list_folders' || name === 'mail_list_annotations' || name === 'mail_list_drafts') {
    return { keys: Object.keys(value), count: Array.isArray(value.items) ? value.items.length : (value.accounts?.length ?? value.folders?.length ?? value.annotations?.length), notice: value.notice?.slice(0, 80) }
  }
  if (name === 'mail_get_message') return { subject: value.subject, bodyState: value.bodyState, bodyTextLen: value.bodyText?.length ?? null, bodyHtmlOmitted: value.bodyHtmlOmitted, attachments: value.attachments?.length, notice: value.notice?.slice(0, 60), keys: Object.keys(value) }
  if (name === 'mail_get_draft' || name === 'mail_create_draft' || name === 'mail_update_draft' || name === 'mail_copy_draft') return { id: value.draft?.id, revision: value.draft?.revision, blocks: value.draft?.blocks?.length, bodyLen: value.draft?.body?.length, notice: value.notice }
  if (name === 'mail_request_send') return { request: value.sendRequest && { id: value.sendRequest.id, status: value.sendRequest.status, requestedBy: value.sendRequest.requestedBy, revision: value.sendRequest.revision }, notice: value.notice }
  if (name === 'mail_read_attachment') return { filename: value.filename, readable: value.readable, unavailableReason: value.unavailableReason, textLen: value.text?.length, truncated: value.truncated }
  return { keys: Object.keys(value) }
}

try {
  // ── Setup: account + sync + grant ──
  const acc = await service.addAccount(owner, {
    email: 'owner@example.test', displayName: 'Owner Tester', imapHost: '127.0.0.1', imapPort: IMAP, imapSecure: true,
    smtpHost: '127.0.0.1', smtpPort: SMTP, smtpSecure: true,
    imapUsername: 'owner@example.test', imapPassword: 'fake-mock-pass', smtpUsername: 'owner@example.test', smtpPassword: 'fake-mock-pass',
  })
  const sync = await service.syncMailbox(owner, acc.id)
  report.setup = { accountId: acc.id, sync }
  tools = createMailTools(service)
  report.toolNames = tools.map(t => t.name)
  report.toolCount = tools.length

  // ── A. No grant: what does the assistant see/experience? ──
  const aListAccounts = await call('mail_list_accounts', {})
  report.noGrant = {
    list_accounts: aListAccounts.ok ? aListAccounts.result.accounts.map((a: any) => ({ id: a.id, email: a.email, grant: a.grant })) : aListAccounts.error?.message,
  }
  const aFolders = await call('mail_list_folders', { accountId: acc.id })
  const aSearch = await call('mail_search_messages', { accountId: acc.id })
  const aSearchNoAcc = await call('mail_search_messages', {})
  report.noGrant.folders = aFolders.ok ? 'ok' : { code: aFolders.error?.code, message: aFolders.error?.message }
  report.noGrant.search = aSearch.ok ? 'ok' : { code: aSearch.error?.code, message: aSearch.error?.message }
  report.noGrant.searchWithoutAccount = aSearchNoAcc.ok ? 'ok' : { code: aSearchNoAcc.error?.code, message: aSearchNoAcc.error?.message }

  // Give read+draft+organize+trash grants
  await service.setGrant(owner, acc.id, { read: true, draft: true, organize: true, trash: true })

  // ── B. Typical agent task: list accounts → folders → search unread → get message → annotation → draft reply → request send ──
  const t0 = Date.now()
  const bAccounts = await call('mail_list_accounts', {})
  const bFolders = await call('mail_list_folders', { accountId: acc.id })
  const inboxId = bFolders.result?.folders?.find((f: any) => f.role === 'inbox')?.id
  const bSearch = await call('mail_search_messages', { accountId: acc.id, folderId: inboxId, limit: 10 })
  const unread = bSearch.result?.items?.filter((i: any) => !i.seen) ?? []
  const bSearchUnread = await call('mail_search_messages', { accountId: acc.id, unread: true })
  const richMsg = (bSearchUnread.result?.items ?? []).find((i: any) => /Quarterly/.test(i.subject ?? '')) ?? unread[0]
  const bGet = await call('mail_get_message', { messageId: richMsg.id })
  const bGetFetch = await call('mail_get_message', { messageId: richMsg.id, fetch: true })
  const bGetFetchAgain = await call('mail_get_message', { messageId: richMsg.id, fetch: true })
  const bThread = await call('mail_get_thread', { messageId: richMsg.id })
  const attachments = bGetFetch.result?.attachments ?? []
  const notes = attachments.find((a: any) => a.filename === 'notes.txt')
  const pdf = attachments.find((a: any) => a.filename === 'report.pdf')
  const bReadNotes = notes ? await call('mail_read_attachment', { attachmentId: notes.id }) : null
  const bReadPdf = pdf ? await call('mail_read_attachment', { attachmentId: pdf.id }) : null
  const bListAnn = await call('mail_list_annotations', { messageId: richMsg.id })
  const bAddAnn = await call('mail_add_annotation', { messageId: richMsg.id, kind: 'summary', body: '季度报告已读：需要核对预算。', anchor: { type: 'message' }, requestId: 'ann-agent-1' })
  const bAddAnnReplay = await call('mail_add_annotation', { messageId: richMsg.id, kind: 'summary', body: '季度报告已读：需要核对预算。', anchor: { type: 'message' }, requestId: 'ann-agent-1' })
  const bListAnn2 = await call('mail_list_annotations', { messageId: richMsg.id })
  report.typicalTask = {
    ms: Date.now() - t0,
    accounts: bAccounts.result?.accounts?.map((a: any) => ({ id: a.id, email: a.email, allowed: a.allowed, grant: a.grant })),
    folders: bFolders.result?.folders?.map((f: any) => ({ path: f.path, role: f.role })),
    unreadSearchCount: bSearchUnread.result?.items?.length,
    richMessage: { id: richMsg.id, subject: richMsg.subject, seen: richMsg.seen, bodyState: richMsg.bodyState },
    getCached: { ok: bGet.ok, bodyState: bGet.result?.bodyState, bodyText: bGet.result?.bodyText, bodyTextTruncated: bGet.result?.bodyTextTruncated, attachments: bGet.result?.attachments?.length },
    getMs: bGet.ms, getFetchMs: bGetFetch.ms, getFetchAgainMs: bGetFetchAgain.ms,
    fetched: { bodyState: bGetFetch.result?.bodyState, bodyTextLen: bGetFetch.result?.bodyText?.length, attachments: bGetFetch.result?.attachments?.map((a: any) => ({ filename: a.filename, contentType: a.contentType, readable: a.readable, downloaded: a.downloaded })) },
    thread: { count: bThread.result?.messages?.length, truncated: bThread.result?.truncated },
    readNotes: bReadNotes ? { ok: bReadNotes.ok, preview: bReadNotes.result?.text?.slice(0, 120), readable: bReadNotes.result?.readable, textLen: bReadNotes.result?.text?.length } : null,
    readPdf: bReadPdf ? { ok: bReadPdf.ok, readable: bReadPdf.result?.readable, unavailableReason: bReadPdf.result?.unavailableReason, text: bReadPdf.result?.text } : null,
    annotations: { before: bListAnn.result?.annotations?.length, add: bAddAnn.ok ? { id: bAddAnn.result?.annotation?.id, status: bAddAnn.result?.annotation?.status } : bAddAnn.error?.message, replaySameId: bAddAnnReplay.ok && bAddAnnReplay.result?.annotation?.id === bAddAnn.result?.annotation?.id, after: bListAnn2.result?.annotations?.length },
  }

  // Draft reply, update, reread, copy, request send
  const createArgs = { accountId: acc.id, kind: 'reply', sourceMessageId: richMsg.id, body: '收到，我来核对预算部分。', requestId: 'draft-agent-1' }
  const cDraft = await call('mail_create_draft', createArgs)
  const draftId = cDraft.result?.draft?.id
  report.typicalTask.draftCreate = cDraft.ok ? { id: draftId, revision: cDraft.result.draft.revision, blocks: cDraft.result.draft.blocks?.length, to: cDraft.result.draft.to, subject: cDraft.result.draft.subject, attachments: cDraft.result.draft.attachments?.length, blockKinds: cDraft.result.draft.blocks?.map((b: any) => b.type) } : { error: cDraft.error?.message }
  report.typicalTask.draftCreateReplay = (await call('mail_create_draft', createArgs)).ok
  const uDraft = await call('mail_update_draft', { draftId, expectedRevision: 1, body: '收到，我来核对预算部分，周五前给你答复。', requestId: 'upd-agent-1' })
  report.typicalTask.draftUpdate = uDraft.ok ? { revision: uDraft.result.draft.revision, body: uDraft.result.draft.body } : { error: uDraft.error?.message }
  const staleUpdate = await call('mail_update_draft', { draftId, expectedRevision: 1, body: 'stale write' })
  report.typicalTask.draftUpdateStale = staleUpdate.ok ? 'unexpected ok' : { code: staleUpdate.error?.code, message: staleUpdate.error?.message, detailKeys: staleUpdate.error?.detail ? Object.keys(staleUpdate.error.detail) : null }
  const gDraft = await call('mail_get_draft', { draftId })
  const lDrafts = await call('mail_list_drafts', {})
  const copy = await call('mail_copy_draft', { draftId, requestId: 'copy-agent-1' })
  const reqSend = await call('mail_request_send', { draftId, expectedRevision: 2, requestId: 'send-agent-1' })
  report.typicalTask.draftRead = gDraft.ok ? { id: gDraft.result.draft.id, revision: gDraft.result.draft.revision, bodyTruncated: gDraft.result.draft.bodyTruncated, blocks: gDraft.result.draft.blocks?.length } : null
  report.typicalTask.draftList = lDrafts.ok ? { items: lDrafts.result.items?.length, first: lDrafts.result.items?.[0] && { id: lDrafts.result.items[0].id, preview: lDrafts.result.items[0].preview, revision: lDrafts.result.items[0].revision } } : null
  report.typicalTask.draftCopy = copy.ok ? { id: copy.result.draft.id, revision: copy.result.draft.revision, copiedFrom: copy.result.draft.kind, attachments: copy.result.draft.attachments?.length } : { error: copy.error?.message }
  report.typicalTask.requestSend = reqSend.ok ? { id: reqSend.result.sendRequest.id, status: reqSend.result.sendRequest.status, requestedBy: reqSend.result.sendRequest.requestedBy, revision: reqSend.result.sendRequest.revision, notice: reqSend.result.notice } : { code: reqSend.error?.code, message: reqSend.error?.message }

  // Agent tries to confirm own request (should be impossible: no tool exists)
  report.typicalTask.confirmToolExists = tools.some(t => /confirm|send$|decline|queue|delete_draft|remove/.test(t.name))
  report.typicalTask.agentConfirmAttempt = await call('mail_request_send', { draftId, expectedRevision: 2, requestId: 'send-agent-1' }).then(r => r.ok ? { replaySameId: r.result.sendRequest.id === reqSend.result?.sendRequest?.id } : { error: r.error?.message })

  // Agent tries to modify another agent's draft and annotations
  const otherAgentRead = await call('mail_get_draft', { draftId }, 'agent-other')
  report.typicalTask.otherAgentGetDraft = otherAgentRead.ok ? 'unexpected ok' : { code: otherAgentRead.error?.code, message: otherAgentRead.error?.message }
  const otherAgentListDrafts = await call('mail_list_drafts', {}, 'agent-other')
  report.typicalTask.otherAgentListDrafts = otherAgentListDrafts.ok ? { count: otherAgentListDrafts.result.items?.length } : { error: otherAgentListDrafts.error?.message }
  const otherAgentListAnn = await call('mail_list_annotations', { messageId: richMsg.id }, 'agent-other')
  report.typicalTask.otherAgentListAnn = otherAgentListAnn.ok ? { count: otherAgentListAnn.result.annotations?.length } : { error: otherAgentListAnn.error?.message }

  // Read via cursor pagination and boundary args
  const page1 = await call('mail_search_messages', { accountId: acc.id, limit: 1 })
  const page2 = page1.result?.nextCursor ? await call('mail_search_messages', { accountId: acc.id, limit: 1, cursor: page1.result.nextCursor }) : null
  report.typicalTask.pagination = { p1: page1.result?.items?.length, next: !!page1.result?.nextCursor, p2: page2?.result?.items?.length, p2next: page2?.result?.nextCursor ?? null }

  // search by folderPath without accountId, and by mismatched folderId/accountId
  const fpathSearch = await call('mail_search_messages', { folderPath: 'INBOX' })
  const mismatch = await call('mail_search_messages', { accountId: acc.id + 'x', folderId: inboxId })
  report.typicalTask.searchFolderPathNoAccount = fpathSearch.ok ? 'ok' : { code: fpathSearch.error?.code, message: fpathSearch.error?.message }
  report.typicalTask.searchMismatch = mismatch.ok ? 'ok' : { code: mismatch.error?.code, message: mismatch.error?.message }

  // update messages (flag/read/move) and trash
  const flag = await call('mail_update_messages', { messageIds: [richMsg.id], flagged: true, requestId: 'upd-msg-1' })
  const flagReplay = await call('mail_update_messages', { messageIds: [richMsg.id], flagged: true, requestId: 'upd-msg-1' })
  const folderMove = bFolders.result?.folders?.find((f: any) => f.path === 'Archive')
  const move = folderMove ? await call('mail_update_messages', { messageIds: [richMsg.id], moveToFolderId: folderMove.id, requestId: 'move-msg-1' }) : null
  report.typicalTask.updateMessages = {
    flag: flag.ok ? { count: flag.result.messages?.length, flagged: flag.result.messages?.[0]?.flagged } : { code: flag.error?.code, message: flag.error?.message },
    flagReplay: flagReplay.ok,
    move: move ? (move.ok ? { folderPath: move.result.messages?.[0]?.folderPath, uid: move.result.messages?.[0]?.uid } : { code: move.error?.code, message: move.error?.message }) : 'no archive folder',
  }
  const welcomeMsg = (bSearch.result?.items ?? []).find((i: any) => /Welcome/.test(i.subject ?? ''))
  const trash = welcomeMsg ? await call('mail_trash_messages', { messageIds: [welcomeMsg.id], requestId: 'trash-1' }) : null
  report.typicalTask.trash = trash ? (trash.ok ? { folderPath: trash.result.messages?.[0]?.folderPath } : { code: trash.error?.code, message: trash.error?.message }) : 'no second msg'

  // Invalid / boundary args: what messages does the model get?
  const badArgs = [
    ['mail_get_message', { messageId: '../etc/passwd' }],
    ['mail_get_message', { messageId: 'nonexistent-id' }],
    ['mail_read_attachment', { attachmentId: 'nonexistent' }],
    ['mail_search_messages', { accountId: acc.id, limit: 51 }],
    ['mail_create_draft', { accountId: acc.id, kind: 'new', body: 'no request id' }],
    ['mail_update_draft', { draftId, expectedRevision: 0, body: 'zero rev' }],
    ['mail_add_annotation', { messageId: richMsg.id, kind: 'bogus', body: 'x', anchor: { type: 'message' } }],
    ['mail_update_messages', { messageIds: [], seen: true }],
    ['mail_trash_messages', { messageIds: ['a'.repeat(81)] }],
    ['mail_list_drafts', { limit: 0 }],
  ]
  report.boundary = []
  for (const [name, args] of badArgs) {
    const r = await call(name, args)
    report.boundary.push({ tool: name, args: Object.keys(args), ok: r.ok, code: r.error?.code, message: r.error?.message })
  }

  // Second account without read grant, to observe if account existence leaks via error text
  const acc2 = await service.addAccount(owner, { email: 'hidden@example.test', displayName: 'Hidden', imapHost: '127.0.0.1', imapPort: IMAP, imapSecure: true, smtpHost: '127.0.0.1', smtpPort: SMTP, smtpSecure: true, imapUsername: 'h', imapPassword: 'p', smtpUsername: 'h', smtpPassword: 'p' })
  const hiddenList = await call('mail_list_accounts', {})
  const hiddenFolders = await call('mail_list_folders', { accountId: acc2.id })
  const hiddenSearch = await call('mail_search_messages', { accountId: acc2.id })
  const hiddenDraft = await call('mail_create_draft', { accountId: acc2.id, kind: 'new', body: 'x', requestId: 'draft-hidden-1' })
  report.hiddenAccount = {
    listed: hiddenList.result?.accounts?.map((a: any) => a.email),
    folders: hiddenFolders.ok ? 'unexpected ok' : { code: hiddenFolders.error?.code, message: hiddenFolders.error?.message },
    search: hiddenSearch.ok ? 'unexpected ok' : { code: hiddenSearch.error?.code, message: hiddenSearch.error?.message },
    createDraft: hiddenDraft.ok ? 'unexpected ok' : { code: hiddenDraft.error?.code, message: hiddenDraft.error?.message },
  }

  // Large output check: get_message full body sizes and rendered lengths
  report.sizes = report.tools.map((t: any) => ({ tool: t.tool, ok: t.ok, renderedBytes: t.renderedBytes, resultBytes: t.resultBytes }))
  report.sampleToolDefinition = {
    search: snippet(tool('mail_search_messages').parameters, 1200),
    listing: tool('mail_list_accounts').description,
  }
} catch (e: any) {
  report.fatal = { message: e?.message, stack: String(e?.stack ?? '').slice(0, 1500) }
} finally {
  writeFileSync(outPath, JSON.stringify(report, null, 1))
  try { await resources.dispose() } catch {}
  try { child.kill('SIGTERM') } catch {}
}
