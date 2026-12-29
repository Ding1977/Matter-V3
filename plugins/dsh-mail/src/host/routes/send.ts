/**
 * Send review, confirmation, delivery and queue routes.
 *
 * The handler bodies live in http.ts; these entries declare the accepted shape so
 * an unknown field or a missing revision fails before any service call.
 */
import { z } from 'zod'
import { MAX, id, rid, revision, type Route } from './schemas.ts'

export const sendRoutes: Route[] = [
{ path: '/api/mail/send/request', mode: 'POST', schema: z.object({ draftId: id, expectedRevision: revision, requestId: rid.optional() }).strict(), run: a => a },
{ path: '/api/mail/send/get', mode: 'POST', schema: z.object({ requestId: id }).strict(), run: a => a },
{ path: '/api/mail/send/list', mode: 'POST', schema: z.object({ draftId: id.optional() }).strict(), run: a => a },
{ path: '/api/mail/send/pending-count', mode: 'POST', schema: z.object({}).strict(), run: a => a },
{ path: '/api/mail/send/confirm', mode: 'POST', schema: z.object({ requestId: id, expectedRevision: revision, expectedDigest: z.string().min(1).max(MAX) }).strict(), run: a => a },
{ path: '/api/mail/send/decline', mode: 'POST', schema: z.object({ requestId: id }).strict(), run: a => a },
{ path: '/api/mail/send/resolve-unknown', mode: 'POST', schema: z.object({ jobId: id, outcome: z.enum(['sent', 'failed']) }).strict(), run: a => a },
{ path: '/api/mail/delivery/get', mode: 'POST', schema: z.object({ jobId: id }).strict(), run: a => a },
{ path: '/api/mail/queue/run', mode: 'POST', schema: z.object({ limit: z.number().int().min(1).max(20).optional() }).strict(), run: a => a },
]
