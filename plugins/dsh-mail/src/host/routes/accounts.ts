/**
 * Account, grant and folder routes.
 *
 * The handler bodies live in http.ts; these entries declare the accepted shape so
 * an unknown field or a missing revision fails before any service call.
 */
import { z } from 'zod'
import { id, empty, accountId, accountInputSchema, type Route } from './schemas.ts'

export const accountsRoutes: Route[] = [
{ path: '/api/mail/accounts/list', mode: 'POST', schema: empty, run: (a, b) => a },
{ path: '/api/mail/accounts/add', mode: 'POST', schema: accountInputSchema, secret: true, run: (a, b) => a },
{ path: '/api/mail/accounts/update', mode: 'POST', schema: z.object({ accountId: id }).merge(accountInputSchema).strict(), secret: true, run: a => a },
{ path: '/api/mail/accounts/test', mode: 'POST', schema: accountId, run: a => a },
{ path: '/api/mail/accounts/sync', mode: 'POST', schema: z.object({ accountId: id, folderPath: z.string().max(512).optional() }).strict(), run: a => a },
{ path: '/api/mail/accounts/remove', mode: 'POST', schema: z.object({ accountId: id, confirmed: z.literal(true) }).strict(), run: a => a },
{ path: '/api/mail/accounts/clear-cache', mode: 'POST', schema: accountId, run: a => a },
{ path: '/api/mail/grants/get', mode: 'POST', schema: accountId, run: a => a },
{ path: '/api/mail/grants/set', mode: 'POST', schema: z.object({ accountId: id, read: z.boolean(), draft: z.boolean(), organize: z.boolean(), trash: z.boolean() }).strict(), run: a => a },
{ path: '/api/mail/folders/list', mode: 'POST', schema: accountId, run: a => a },
]
