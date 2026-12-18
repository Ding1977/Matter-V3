/**
 * Local settings, operation log and change feed.
 *
 * The handler bodies live in http.ts; these entries declare the accepted shape so
 * an unknown field or a missing revision fails before any service call.
 */
import { z } from 'zod'
import { empty, type Route } from './schemas.ts'

export const settingsRoutes: Route[] = [
{ path: '/api/mail/settings/get', mode: 'POST', schema: empty, run: a => a },
{ path: '/api/mail/settings/set', mode: 'POST', schema: z.object({ retentionDays: z.number().int().min(0).max(3650).optional(), maxAttachmentBytes: z.number().int().min(1024).max(32 * 1024 * 1024).optional(), remoteImagePolicy: z.enum(['block', 'allow']).optional(), aiEnabled: z.boolean().optional() }).strict().refine(v => v.retentionDays !== undefined || v.maxAttachmentBytes !== undefined || v.remoteImagePolicy !== undefined || v.aiEnabled !== undefined, 'Nothing to update.'), run: a => a },
{ path: '/api/mail/operations/list', mode: 'POST', schema: z.object({ afterSeq: z.number().int().min(0).optional(), limit: z.number().int().min(1).max(100).optional() }).strict(), run: a => a },
{ path: '/api/mail/changes/list', mode: 'POST', schema: z.object({ afterSeq: z.number().int().min(0).optional(), limit: z.number().int().min(1).max(200).optional() }).strict(), run: a => a },
]
