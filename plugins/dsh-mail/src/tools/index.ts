import { z } from 'zod'
import { defineTool, type ToolDefinition, type ToolRunContext, type ParameterSchemaSpec as PS, type ValueSchemaSpec as VS, type StringValueSchemaSpec, type BooleanValueSchemaSpec, type IntegerValueSchemaSpec } from '@deepseek-ai/dsh-tools'
import type { Actor, Draft, DraftSummary, EmailAddress, SendRequestView } from '../domain/types.ts'
import type { MailService } from '../service/mail-service.ts'

/**
 * The complete model-facing surface. There is deliberately no tool for
 * confirming/declining/sending, resolving delivery, running the queue,
 * grants, settings, account removal, paths or raw attachment upload.
 */
export const MAIL_TOOL_NAMES = [
  'mail_list_accounts', 'mail_list_folders', 'mail_search_messages', 'mail_get_message',
  'mail_get_thread', 'mail_read_attachment', 'mail_list_annotations', 'mail_add_annotation',
  'mail_create_draft', 'mail_update_draft', 'mail_get_draft', 'mail_list_drafts',
  'mail_copy_draft', 'mail_request_send', 'mail_update_messages', 'mail_trash_messages',
] as const

/** Fixed projections: no server/TLS fields, credential data, storage paths, hashes, or raw MIME for the model. */
function summary(m: any) {
  return { id: m.id, accountId: m.accountId, folderId: m.folderId, folderPath: m.folderPath, uid: m.uid, subject: m.subject,
    from: m.from, to: m.to, preview: m.preview, date: m.date, internalDate: m.internalDate, seen: m.seen, flagged: m.flagged,
    hasAttachments: m.hasAttachments, size: m.size, bodyState: m.bodyState }
}
function draft(d: Draft) {
  return { id: d.id, accountId: d.accountId, kind: d.kind, sourceMessageId: d.sourceMessageId, revision: d.revision, state: d.state,
    from: d.from, to: d.to, cc: d.cc, bcc: d.bcc, subject: d.subject, body: d.body, blocks: d.blocks, inReplyTo: d.inReplyTo, references: d.references,
    attachments: d.attachments.map(a => ({ id: a.id, filename: a.filename, contentType: a.contentType, size: a.size })),
    createdBy: d.createdBy, createdAt: d.createdAt, updatedAt: d.updatedAt }
}
function draftSummary(d: DraftSummary) {
  return { id: d.id, accountId: d.accountId, kind: d.kind, sourceMessageId: d.sourceMessageId, revision: d.revision, state: d.state,
    from: d.from, to: d.to, cc: d.cc, bcc: d.bcc, subject: d.subject, preview: d.preview, inReplyTo: d.inReplyTo, references: d.references,
    attachments: d.attachments.map(a => ({ id: a.id, filename: a.filename, contentType: a.contentType, size: a.size })),
    createdBy: d.createdBy, createdAt: d.createdAt, updatedAt: d.updatedAt }
}
function annotation(a: any) { return { id: a.id, messageId: a.messageId, actorKind: a.actorKind, kind: a.kind, body: a.body, anchor: a.anchor, status: a.status, createdAt: a.createdAt, updatedAt: a.updatedAt } }
function attachmentMeta(a: any) { return { id: a.id, filename: a.filename, contentType: a.contentType, size: a.size, disposition: a.disposition, contentId: a.contentId, downloaded: a.downloaded, readable: a.readable } }
function addresses(list: any): EmailAddress[] { return Array.isArray(list) ? list.map(a => ({ name: typeof a?.name === 'string' ? a.name : '', address: typeof a?.address === 'string' ? a.address : '' })) : [] }
/** Public delivery state summary; internal raw MIME and recipient-by-recipient private details never leave the service. */
function sendSnapshot(s: SendRequestView['snapshot']) {
  return { draftId: s.draftId, revision: s.revision, accountId: s.accountId, from: { name: s.from.name, address: s.from.address },
    to: addresses(s.to), cc: addresses(s.cc), bcc: addresses(s.bcc), subject: s.subject, body: s.body, inReplyTo: s.inReplyTo, references: s.references ?? [],
    attachments: (s.attachments ?? []).map(a => ({ id: a.id, filename: a.filename, contentType: a.contentType, size: a.size })) }
}
function sendRequest(r: SendRequestView) {
  return { id: r.id, draftId: r.draftId, revision: r.revision, status: r.status, requestedBy: r.requestedBy,
    jobId: r.jobId, createdAt: r.createdAt, updatedAt: r.updatedAt, snapshot: sendSnapshot(r.snapshot),
    // The digest is opaque review evidence for the owner UI; it is not a credential.
    digest: r.digest }
}
/** All payloads and errors are plain text for the model; no HTML or raw emails. */
function renderText(value: unknown): { type: 'text'; text: string }[] {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
}
const draftNotice = 'This is only a pending confirmation view. No message has been sent. Only the mailbox owner can review and confirm it in the mailbox panel.'
const wroteNotice = 'Requested action: local draft/annotation/metadata change. This model tool cannot send mail or run the delivery queue.'

/** Agent identity comes only from the execution context supplied by the host, never from model arguments. */
function agentActor(exec: ToolRunContext, signal: AbortSignal): Actor {
  if (signal.aborted) throw new Error('The mail tool call was cancelled before it started.')
  const sessionId: unknown = (exec.agent as { id?: unknown } | undefined)?.id
  if (typeof sessionId !== 'string' || sessionId.length === 0 || sessionId.length > 256) throw new Error('A trusted agent identity is required to use mail tools.')
  return { kind: 'agent', id: `dsh:${sessionId}` }
}

/*
 * The registry's authoring DSL is intentionally not a raw JSON Schema. Its
 * root exports project the final JSON Schema, while `defineTool` and
 * `validateArgs` consume this same value/parameter description. Keep the
 * objects here in DSL form and compile them with the real package helpers.
 */
const openJson: VS = { type: 'json' }
const obj = (properties: PS = {}, additionalProperties = false): VS => ({ type: 'object', properties, additionalProperties })
const arr = (items: VS): VS => ({ type: 'array', items })
const str = (): StringValueSchemaSpec => ({ type: 'string' })
const bool = (): BooleanValueSchemaSpec => ({ type: 'boolean' })
const integer = (): IntegerValueSchemaSpec => ({ type: 'integer' })
const req = <T extends VS>(value: T): T & { readonly required: true } => ({ ...value, required: true })
const nameField = (): StringValueSchemaSpec => ({ type: 'string', description: 'Opaque identifier returned by a previous mail tool.' })
const msgItem = obj({
  id: str(), accountId: str(), folderId: str(), folderPath: str(), uid: integer(), subject: str(), from: openJson, to: openJson,
  preview: str(), date: openJson, internalDate: openJson, seen: bool(), flagged: bool(), hasAttachments: bool(), size: openJson,
  bodyState: { type: 'string', enum: ['summary', 'hydrated'] },
})
const attachmentItem = obj({ id: str(), filename: str(), contentType: str(), size: integer() })
const draftItem = obj({
  id: str(), accountId: str(), kind: { type: 'string', enum: ['new', 'reply', 'reply_all', 'forward'] }, sourceMessageId: openJson,
  revision: integer(), state: { type: 'string', enum: ['open', 'sent', 'partial'] }, from: openJson, to: openJson, cc: openJson, bcc: openJson,
  subject: str(), body: str(), blocks: arr(openJson), inReplyTo: openJson, references: arr(str()), attachments: arr(attachmentItem),
  createdBy: { type: 'string', enum: ['user', 'agent'] }, createdAt: str(), updatedAt: str(),
})
const draftSummaryItem = obj({
  id: str(), accountId: str(), kind: { type: 'string', enum: ['new', 'reply', 'reply_all', 'forward'] }, sourceMessageId: openJson,
  revision: integer(), state: { type: 'string', enum: ['open', 'sent', 'partial'] }, from: openJson, to: openJson, cc: openJson, bcc: openJson,
  subject: str(), preview: str(), inReplyTo: openJson, references: arr(str()), attachments: arr(attachmentItem),
  createdBy: { type: 'string', enum: ['user', 'agent'] }, createdAt: str(), updatedAt: str(),
})
const pageMsg = obj({ items: arr(msgItem), nextCursor: openJson })
const pageDraftSummary = obj({ items: arr(draftSummaryItem), nextCursor: openJson })
const draftResult = obj({ draft: draftItem, notice: str() })
const messageUpdateResult = obj({ messages: arr(msgItem), notice: str() })
const annotationResult = obj({ annotation: openJson })

export function createMailTools(service: MailService): ToolDefinition[] {
  const id = z.string().min(1).max(80).regex(/^[A-Za-z0-9_-]+$/)
  const rid = z.string().min(1).max(128).regex(/^[A-Za-z0-9._:-]+$/)
  const stringArray = () => arr(str())
  const textSchema = z.string().max(500_000)
  const addressList = z.array(z.string().max(1000)).max(100)
  const revisionNumber = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER)
  const listArgs = z.object({ accountId: id.optional(), limit: z.number().int().min(1).max(50).optional(), cursor: z.string().max(1000).optional() }).strict()
  const optionalKey = (v: { requestId?: string | undefined; request_id?: string | undefined }) => v.requestId ?? v.request_id
  const noAliasConflict = (v: { requestId?: string | undefined; request_id?: string | undefined }) => !(v.requestId && v.request_id && v.requestId !== v.request_id)
  const parse = <T,>(schema: z.ZodType<T>, raw: unknown): T => {
    const checked = schema.safeParse(raw)
    if (!checked.success) throw new Error('The mail tool arguments are invalid.')
    return checked.data
  }
  /** The trusted execution context is the only actor source; HTTP can never call this closure. */
  const execute = async <T>(exec: ToolRunContext, work: (caller: Actor) => Promise<T>): Promise<T> => {
    const caller = agentActor(exec, exec.signal)
    if (exec.signal.aborted) throw new Error('The mail tool call was cancelled before it started.')
    const value = await work(caller)
    if (exec.signal.aborted) throw new Error('The mail tool call was cancelled.')
    return value
  }

  // The package's tuple-wide output inference is too deep for this registry table. Keep the real defineTool as the sole compiler; only the heterogeneous wrapper's types are erased here.
  type AuthoredTool = { name: string; description: string; parameters: PS; output: { schema: VS; render(args: unknown, value: unknown): { type: 'text'; text: string }[] }; execute(args: unknown, exec: ToolRunContext): Promise<unknown> }
  const authored = defineTool as unknown as (options: AuthoredTool) => ToolDefinition
  const tool = (options: AuthoredTool): ToolDefinition => authored(options)
  const listAccounts = tool({
    name: 'mail_list_accounts',
    description: 'List mailboxes the assistant may use. Credentials and server configuration are not returned.',
    parameters: {},
    output: { schema: obj({ accounts: arr(obj({ id: str(), email: str(), displayName: str(), allowed: bool(), grant: openJson })) }), render: (_a, value) => renderText(value) },
    execute: async (_a, exec) => execute(exec, async caller => ({ accounts: (await service.listAccounts(caller)).map((a: any) => ({ id: a.id, email: a.email, displayName: a.displayName, allowed: a.allowed === true, grant: a.grant })) })),
  }) as unknown as ToolDefinition
  const listFolders = tool({
    name: 'mail_list_folders', description: 'List folders from the local cache. This does not refresh from the mail server.',
    parameters: { accountId: req(nameField()) },
    output: { schema: obj({ folders: arr(openJson) }), render: (_a, value) => renderText(value) },
    execute: async (a: any, exec: ToolRunContext) => {
      const check = parse(z.object({ accountId: id }).strict(), a) as { accountId: string }
      return execute(exec, async caller => ({ folders: (await service.listFolders(caller, check.accountId)).map(f => ({ id: f.id, accountId: f.accountId, path: f.path, name: f.name, role: f.role, selectable: f.selectable, total: f.total, unseen: f.unseen })) }))
    },
  }) as unknown as ToolDefinition
  const searchMessages = tool({
    name: 'mail_search_messages',
    description: 'Search locally cached messages; empty results do not prove the server has no matching mail. accountId is required with folderPath. Returns summaries without HTML or raw MIME.',
    parameters: {
      accountId: str(), folderId: str(), folderPath: str(), limit: integer(), cursor: str(), text: str(), from: str(), to: str(), subject: str(),
      unread: bool(), flagged: bool(), hasAttachments: bool(), after: str(), before: str(),
    },
    output: { schema: pageMsg, render: (_a, value) => renderText(value) },
    execute: async (a: any, exec: ToolRunContext) => {
      const query = parse(z.object({
        accountId: id.optional(), folderId: id.optional(), folderPath: z.string().min(1).max(1000).optional(), limit: z.number().int().min(1).max(50).optional(), cursor: z.string().max(1000).optional(),
        text: z.string().max(200).optional(), from: z.string().max(200).optional(), to: z.string().max(200).optional(), subject: z.string().max(200).optional(),
        unread: z.boolean().optional(), flagged: z.boolean().optional(), hasAttachments: z.boolean().optional(), after: z.string().max(80).optional(), before: z.string().max(80).optional(),
      }).strict(), a)
      return execute(exec, async caller => {
        // Filter absent properties rather than passing explicit undefined through exact optional types.
        const safeQuery: any = Object.fromEntries(Object.entries(query).filter(([, value]) => value !== undefined))
        const page = await service.searchMessages(caller, safeQuery)
        return { items: page.items.map(summary), nextCursor: page.nextCursor }
      })
    },
  }) as unknown as ToolDefinition
  const getMessage = tool({
    name: 'mail_get_message', description: 'Read a locally cached message. This does not fetch from the mail server. Only plain text is shown to the model; HTML is omitted and marked if present.',
    parameters: { messageId: req(nameField()) },
    output: { schema: obj({ message: openJson, thread: openJson }), render: (_a, value) => renderText(value) },
    execute: async (a: any, exec: ToolRunContext) => {
      const check = parse(z.object({ messageId: id }).strict(), a) as { messageId: string }
      return execute(exec, async caller => {
        const open = await service.getMessage(caller, check.messageId)
        const m: any = open.message
        const { bodyHtml: _html, ...safe } = m
        const body = typeof m.bodyText === 'string' ? m.bodyText : null
        return { message: { ...safe, bodyText: body === null ? null : body.slice(0, 200_000), bodyTextTruncated: body !== null && body.length > 200_000, bodyHtmlOmitted: typeof m.bodyHtml === 'string', attachments: (m.attachments ?? []).map(attachmentMeta) }, thread: open.thread ? { id: open.thread.id, messages: open.thread.messages.map(summary), truncated: open.thread.truncated } : null }
      })
    },
  }) as unknown as ToolDefinition
  const getThread = tool({
    name: 'mail_get_thread', description: 'Read a cached conversation with summaries only; never fetches from the mail server.',
    parameters: { messageId: req(nameField()), limit: integer() },
    output: { schema: obj({ id: str(), messages: arr(msgItem), truncated: bool() }), render: (_a, value) => renderText(value) },
    execute: async (a: any, exec: ToolRunContext) => {
      const check = parse(z.object({ messageId: id, limit: z.number().int().min(1).max(100).optional() }).strict(), a) as { messageId: string; limit?: number }
      return execute(exec, async caller => {
        const thread = await service.getThread(caller, check.messageId, check.limit ?? 30)
        return { id: thread.id, messages: thread.messages.map(summary), truncated: thread.truncated }
      })
    },
  }) as unknown as ToolDefinition
  const readAttachment = tool({
    name: 'mail_read_attachment', description: 'Read text from an already downloaded, text-readable attachment. At most 16,000 characters; binary bytes and filesystem paths are never returned.',
    parameters: { attachmentId: req(nameField()) },
    output: { schema: obj({ filename: str(), contentType: str(), text: str(), truncated: bool() }), render: (_a, value) => renderText(value) },
    execute: async (a: any, exec: ToolRunContext) => {
      const check = parse(z.object({ attachmentId: id }).strict(), a) as { attachmentId: string }
      return execute(exec, async caller => {
        const att = await service.readAttachment(caller, check.attachmentId)
        const textual = /^text\//i.test(att.contentType) || /^application\/(json|xml|ld\+json)$/i.test(att.contentType) || /^message\/rfc822$/i.test(att.contentType)
        const limit = 16_000
        const decoded = textual && att.bytes.length > 0 ? att.bytes.toString('utf8') : ''
        return { filename: att.filename, contentType: att.contentType, text: decoded.slice(0, limit), truncated: Boolean(att.truncated) || decoded.length > limit || (!textual && att.bytes.length > 0) }
      })
    },
  }) as unknown as ToolDefinition
  const listAnnotations = tool({
    name: 'mail_list_annotations', description: 'List annotations attached to a cached message. Only annotations authored by this assistant are shown to it.',
    parameters: { messageId: req(nameField()) },
    output: { schema: obj({ annotations: arr(openJson) }), render: (_a, value) => renderText(value) },
    execute: async (a: any, exec: ToolRunContext) => {
      const check = parse(z.object({ messageId: id }).strict(), a) as { messageId: string }
      return execute(exec, async caller => ({ annotations: (await service.listAnnotations(caller, check.messageId)).filter(a => a.actorKind === 'agent' && a.actorId === caller.id).map(annotation) }))
    },
  }) as unknown as ToolDefinition
  const addAnnotation = tool({
    name: 'mail_add_annotation', description: 'Add a note, summary, todo or question to a cached message. A selection anchor requires exact plain-text indices and quote; it never edits the original message.',
    parameters: {
      messageId: req(nameField()), kind: req({ type: 'string', enum: ['summary', 'todo', 'question', 'note'] }), body: req(str()),
      anchor: req({ type: 'json' }), requestId: str(), request_id: str(),
    },
    output: { schema: annotationResult, render: (_a, value) => renderText(value) },
    execute: async (a: any, exec: ToolRunContext) => {
      const check = parse(z.object({
        messageId: id, kind: z.enum(['summary', 'todo', 'question', 'note']), body: z.string().min(1).max(8000),
        anchor: z.discriminatedUnion('type', [z.object({ type: z.literal('message') }).strict(), z.object({ type: z.literal('selection'), start: z.number().int().min(0).max(500_000), end: z.number().int().min(1).max(500_000), quote: z.string().min(1).max(2000) }).strict()]),
        requestId: rid.optional(), request_id: rid.optional(),
      }).strict().refine(v => noAliasConflict(v), 'Conflicting idempotency keys.'), a) as any
      return execute(exec, async caller => {
        const input: Parameters<typeof service.addAnnotation>[1] = { messageId: check.messageId, kind: check.kind, body: check.body, anchor: check.anchor }
        const result = await service.addAnnotation(caller, input, optionalKey(check))
        return { annotation: annotation(result) }
      })
    },
  }) as unknown as ToolDefinition
  const createDraft = tool({
    name: 'mail_create_draft', description: 'Create a local new, reply, reply_all or forward draft from a cached message. requestId is required. This never sends; notify the user that the draft awaits review and confirmation.',
    parameters: {
      accountId: req(nameField()), kind: req({ type: 'string', enum: ['new', 'reply', 'reply_all', 'forward'] }), sourceMessageId: str(), to: stringArray(), cc: stringArray(), bcc: stringArray(),
      subject: str(), body: str(), blocks: arr(openJson), requestId: req(str()),
    },
    output: { schema: draftResult, render: (_a, value) => renderText(value) },
    execute: async (a: any, exec: ToolRunContext) => {
      const check = parse(z.object({ accountId: id, kind: z.enum(['new', 'reply', 'reply_all', 'forward']), sourceMessageId: z.union([id, z.null()]).optional(), to: addressList.optional(), cc: addressList.optional(), bcc: addressList.optional(), subject: textSchema.max(998).optional(), body: textSchema.optional(), blocks: z.array(z.unknown()).max(500).optional(), requestId: rid }).strict(), a) as any
      return execute(exec, async caller => {
        const input: any = { accountId: check.accountId, kind: check.kind, requestId: check.requestId, ...(check.sourceMessageId === undefined ? {} : { sourceMessageId: check.sourceMessageId }), ...(check.to === undefined ? {} : { to: check.to }), ...(check.cc === undefined ? {} : { cc: check.cc }), ...(check.bcc === undefined ? {} : { bcc: check.bcc }), ...(check.subject === undefined ? {} : { subject: check.subject }), ...(check.body === undefined ? {} : { body: check.body }), ...(check.blocks === undefined ? {} : { blocks: check.blocks }) }
        return { draft: draft(await service.createDraft(caller, input)), notice: draftNotice }
      })
    },
  }) as unknown as ToolDefinition
  const updateDraft = tool({
    name: 'mail_update_draft', description: 'Edit fields on the assistant\'s own draft with its current expectedRevision. Stale revisions fail instead of overwriting. No validation, clearing of recipients, or sending is offered; reread the draft afterwards.',
    parameters: {
      draftId: req(nameField()), expectedRevision: req(integer()), to: stringArray(), cc: stringArray(), bcc: stringArray(), subject: str(), body: str(), blocks: arr(openJson), requestId: str(),
    },
    output: { schema: draftResult, render: (_a, value) => renderText(value) },
    execute: async (a: any, exec: ToolRunContext) => {
      const check = parse(z.object({ draftId: id, expectedRevision: revisionNumber, to: addressList.min(1).optional(), cc: addressList.optional(), bcc: addressList.optional(), subject: textSchema.max(998).optional(), body: textSchema.optional(), blocks: z.array(z.unknown()).max(500).optional(), requestId: rid.optional() }).strict().refine(v => v.to !== undefined || v.cc !== undefined || v.bcc !== undefined || v.subject !== undefined || v.body !== undefined || v.blocks !== undefined, 'Nothing to update.'), a) as any
      return execute(exec, async caller => {
        const input: any = { draftId: check.draftId, expectedRevision: check.expectedRevision, ...(check.to === undefined ? {} : { to: check.to }), ...(check.cc === undefined ? {} : { cc: check.cc }), ...(check.bcc === undefined ? {} : { bcc: check.bcc }), ...(check.subject === undefined ? {} : { subject: check.subject }), ...(check.body === undefined ? {} : { body: check.body }), ...(check.blocks === undefined ? {} : { blocks: check.blocks }), ...(check.requestId === undefined ? {} : { requestId: check.requestId }) }
        return { draft: draft(await service.updateDraft(caller, input)), notice: draftNotice }
      })
    },
  }) as unknown as ToolDefinition
  const getDraft = tool({
    name: 'mail_get_draft', description: 'Read one of the assistant\'s own local drafts for review. Never sends or fetches.',
    parameters: { draftId: req(nameField()) },
    output: { schema: draftResult, render: (_a, value) => renderText(value) },
    execute: async (a: any, exec: ToolRunContext) => {
      const check = parse(z.object({ draftId: id }).strict(), a) as { draftId: string }
      return execute(exec, async caller => ({ draft: draft(await service.getDraft(caller, check.draftId)), notice: draftNotice }))
    },
  }) as unknown as ToolDefinition
  const listDrafts = tool({
    name: 'mail_list_drafts', description: 'List the assistant\'s own editable drafts in the local cache as summaries with a plain-text preview. Use mail_get_draft for the full body and block tree. Never sends or fetches.',
    parameters: { accountId: str(), limit: integer(), cursor: str() },
    output: { schema: pageDraftSummary, render: (_a, value) => renderText(value) },
    execute: async (a: any, exec: ToolRunContext) => {
      const check = parse(listArgs, a) as any
      return execute(exec, async caller => {
        const q: any = { ...(check.accountId === undefined ? {} : { accountId: check.accountId }), ...(check.limit === undefined ? {} : { limit: check.limit }), ...(check.cursor === undefined ? {} : { cursor: check.cursor }) }
        const page = await service.listDrafts(caller, q)
        return { items: page.items.map(draftSummary), nextCursor: page.nextCursor }
      })
    },
  }) as unknown as ToolDefinition
  const copyDraft = tool({
    name: 'mail_copy_draft', description: 'Copy one of the assistant\'s own local drafts into an independent editable draft. requestId is required. Attachments are copied by the host, not read from model-supplied paths. Never sends.',
    parameters: { draftId: req(nameField()), requestId: req(str()) },
    output: { schema: draftResult, render: (_a, value) => renderText(value) },
    execute: async (a: any, exec: ToolRunContext) => {
      const check = parse(z.object({ draftId: id, requestId: rid }).strict(), a) as { draftId: string; requestId: string }
      return execute(exec, async caller => ({ draft: draft(await service.copyDraft(caller, check.draftId, check.requestId)), notice: draftNotice }))
    },
  }) as unknown as ToolDefinition
  const requestSend = tool({
    name: 'mail_request_send', description: 'Create a pending request for the mailbox owner to review the current local draft. Never sends, confirms or delivers. Clearly tell the user it awaits owner confirmation and has not been sent.',
    parameters: { draftId: req(nameField()), expectedRevision: req(integer()), requestId: str() },
    output: { schema: obj({ sendRequest: openJson, notice: str() }), render: (_a, value) => renderText(value) },
    execute: async (a: any, exec: ToolRunContext) => {
      const check = parse(z.object({ draftId: id, expectedRevision: revisionNumber, requestId: rid.optional() }).strict(), a) as any
      return execute(exec, async caller => ({ sendRequest: sendRequest(await service.requestSend(caller, check.draftId, check.expectedRevision, check.requestId)), notice: draftNotice }))
    },
  }) as unknown as ToolDefinition
  const updateMessages = tool({
    name: 'mail_update_messages', description: 'Request seen/flagged changes or a folder move for cached messages with the assistant\'s organize permission. Requires a live mail connection; unavailable without one. Never sends.',
    parameters: { messageIds: req(stringArray()), seen: bool(), flagged: bool(), moveToFolderId: str(), requestId: str() },
    output: { schema: messageUpdateResult, render: (_a, value) => renderText(value) },
    execute: async (a: any, exec: ToolRunContext) => {
      const check = parse(z.object({ messageIds: z.array(id).min(1).max(50), seen: z.boolean().optional(), flagged: z.boolean().optional(), moveToFolderId: id.optional(), requestId: rid.optional() }).strict().refine(v => v.seen !== undefined || v.flagged !== undefined || v.moveToFolderId !== undefined, 'Nothing to update.'), a) as any
      return execute(exec, async caller => {
        const input: any = { messageIds: check.messageIds, ...(check.seen === undefined ? {} : { seen: check.seen }), ...(check.flagged === undefined ? {} : { flagged: check.flagged }), ...(check.moveToFolderId === undefined ? {} : { moveToFolderId: check.moveToFolderId }) }
        const result = await service.updateMessages(caller, input, check.requestId)
        return { messages: result.messages.map(summary), notice: wroteNotice }
      })
    },
  }) as unknown as ToolDefinition
  const trashMessages = tool({
    name: 'mail_trash_messages', description: 'Move cached messages to Trash with the assistant\'s trash permission. Requires a live mail connection; unavailable without one. Never permanently removes data and never sends.',
    parameters: { messageIds: req(stringArray()), requestId: str() },
    output: { schema: messageUpdateResult, render: (_a, value) => renderText(value) },
    execute: async (a: any, exec: ToolRunContext) => {
      const check = parse(z.object({ messageIds: z.array(id).min(1).max(50), requestId: rid.optional() }).strict(), a) as any
      return execute(exec, async caller => {
        const input: any = { messageIds: check.messageIds, ...(check.requestId === undefined ? {} : { requestId: check.requestId }) }
        const result = await service.trashMessages(caller, input)
        return { messages: result.messages.map(summary), notice: wroteNotice }
      })
    },
  }) as unknown as ToolDefinition

  // Return the actual definitions built by defineTool; the annotation table mirrors their exported names.
  const definitions: ToolDefinition[] = [listAccounts, listFolders, searchMessages, getMessage, getThread, readAttachment, listAnnotations, addAnnotation, createDraft, updateDraft, getDraft, listDrafts, copyDraft, requestSend, updateMessages, trashMessages]
  if (definitions.length !== MAIL_TOOL_NAMES.length || definitions.some((d, i) => d.name !== MAIL_TOOL_NAMES[i])) throw new Error('Mail tool registration is inconsistent.')
  return definitions
}
