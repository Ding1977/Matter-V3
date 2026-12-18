/**
 * Annotation reads and writes on a cached message.
 *
 * The handler bodies live in http.ts; these entries declare the accepted shape so
 * an unknown field or a missing revision fails before any service call.
 */
import { z } from 'zod'
import { id, rid, count, type Route } from './schemas.ts'

export const annotationsRoutes: Route[] = [
{ path: '/api/mail/annotations/list', mode: 'POST', schema: z.object({ messageId: id }).strict(), run: a => a },
{ path: '/api/mail/annotations/add', mode: 'POST', schema: z.object({ messageId: id, kind: z.enum(['summary', 'todo', 'question', 'note']), body: z.string().min(1).max(8000), anchor: z.discriminatedUnion('type', [z.object({ type: z.literal('message') }).strict(), z.object({ type: z.literal('selection'), start: count.max(500000), end: z.number().int().min(1).max(500000), quote: z.string().min(1).max(2000) }).strict()]), requestId: rid.optional() }).strict(), run: a => a },
{ path: '/api/mail/annotations/status', mode: 'POST', schema: z.object({ annotationId: id, status: z.enum(['open', 'resolved']) }).strict(), run: a => a },
]
