/**
 * Draft create, update, copy, attachment and read routes.
 *
 * The handler bodies live in http.ts; these entries declare the accepted shape so
 * an unknown field or a missing revision fails before any service call.
 */
import { z } from 'zod'
import { id, text, rid, revision, addresses, type Route } from './schemas.ts'

export const draftsRoutes: Route[] = [
{ path: '/api/mail/drafts/create', mode: 'POST', schema: z.object({ accountId: id, kind: z.enum(['new', 'reply', 'reply_all', 'forward']), sourceMessageId: id.nullable().optional(), to: addresses.optional(), cc: addresses.optional(), bcc: addresses.optional(), subject: text(998).optional(), body: text(500000).optional(), blocks: z.array(z.unknown()).max(500).optional(), requestId: rid }).strict(), run: a => a },
{ path: '/api/mail/drafts/update', mode: 'POST', schema: z.object({ draftId: id, expectedRevision: revision, to: addresses.min(1).optional(), cc: addresses.optional(), bcc: addresses.optional(), subject: text(998).optional(), body: text(500000).optional(), blocks: z.array(z.unknown()).max(500).optional(), requestId: rid }).strict().refine(v => v.to !== undefined || v.cc !== undefined || v.bcc !== undefined || v.subject !== undefined || v.body !== undefined || v.blocks !== undefined, 'Nothing to update.'), run: a => a },
{ path: '/api/mail/drafts/copy', mode: 'POST', schema: z.object({ draftId: id, requestId: rid }).strict(), run: a => a },
{ path: '/api/mail/drafts/get', mode: 'POST', schema: z.object({ draftId: id }).strict(), run: a => a },
{ path: '/api/mail/drafts/list', mode: 'POST', schema: z.object({ accountId: id.optional(), limit: z.number().int().min(1).max(50).optional(), cursor: z.string().max(1000).optional() }).strict(), run: a => a },
{ path: '/api/mail/drafts/attachment-add', mode: 'POST', schema: z.object({ draftId: id, expectedRevision: revision, filename: z.string().min(1).max(240), contentType: z.string().min(1).max(120), dataBase64: z.string().min(4).max(45 * 1024 * 1024) }).strict(), run: a => a },
{ path: '/api/mail/drafts/attachment-remove', mode: 'POST', schema: z.object({ draftId: id, attachmentId: id, expectedRevision: revision }).strict(), run: a => a },
]
