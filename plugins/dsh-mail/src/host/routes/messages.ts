/**
 * Cached message and attachment reads plus flag and trash writes.
 *
 * The handler bodies live in http.ts; these entries declare the accepted shape so
 * an unknown field or a missing revision fails before any service call.
 */
import { z } from 'zod'
import { id, rid, type Route } from './schemas.ts'

export const messagesRoutes: Route[] = [
{ path: '/api/mail/messages/list', mode: 'POST', schema: z.object({ accountId: z.string().max(80).optional(), folderPath: z.string().max(1000).optional(), folderId: z.string().max(80).optional(), limit: z.number().int().min(1).max(100).optional(), cursor: z.string().max(1000).optional() }).strict(), run: a => a },
{ path: '/api/mail/messages/search', mode: 'POST', schema: z.object({ accountId: id.optional(), folderPath: z.string().max(1000).optional(), folderId: id.optional(), limit: z.number().int().min(1).max(50).optional(), cursor: z.string().max(1000).optional(), text: z.string().max(200).optional(), from: z.string().max(200).optional(), to: z.string().max(200).optional(), subject: z.string().max(200).optional(), unread: z.boolean().optional(), flagged: z.boolean().optional(), hasAttachments: z.boolean().optional(), after: z.string().max(80).optional(), before: z.string().max(80).optional() }).strict(), run: a => a },
{ path: '/api/mail/messages/get', mode: 'POST', schema: z.object({ messageId: id }).strict(), run: a => a },
{ path: '/api/mail/messages/cache-body', mode: 'POST', schema: z.object({ accountId: id, messageId: id }).strict(), run: a => a },
{ path: '/api/mail/messages/thread', mode: 'POST', schema: z.object({ messageId: id, limit: z.number().int().min(1).max(100).optional() }).strict(), run: a => a },
{ path: '/api/mail/messages/attachment', mode: 'POST', schema: z.object({ attachmentId: id }).strict(), run: a => a },
{ path: '/api/mail/messages/attachment-file', mode: 'POST', schema: z.object({ attachmentId: id }).strict(), run: a => a },
{ path: '/api/mail/messages/inline-images', mode: 'POST', schema: z.object({ messageId: id }).strict(), run: a => a },
{ path: '/api/mail/messages/remote-image', mode: 'POST', schema: z.object({ messageId: id, url: z.string().min(8).max(2048) }).strict(), run: a => a },
{ path: '/api/mail/messages/update', mode: 'POST', schema: z.object({ messageIds: z.array(id).min(1).max(50), seen: z.boolean().optional(), flagged: z.boolean().optional(), moveToFolderId: id.optional(), requestId: rid }).strict().refine(v => v.seen !== undefined || v.flagged !== undefined || v.moveToFolderId !== undefined, 'Nothing to update.'), run: a => a },
{ path: '/api/mail/messages/trash', mode: 'POST', schema: z.object({ messageIds: z.array(id).min(1).max(50), requestId: rid }).strict(), run: a => a },
]
