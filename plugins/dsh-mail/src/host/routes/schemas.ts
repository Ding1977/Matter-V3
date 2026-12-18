/**
 * Shared request boundaries for every mail route.
 *
 * Unknown fields, malformed types and missing revisions are rejected before a
 * route runs, so a handler never re-validates its own shape. The schemas stay in
 * one place because several resources accept the same identifier and address
 * forms; each resource file only declares the fields its own operations need.
 */
import { z } from 'zod'

/** One route: its path, method, optional body schema and the handler that runs after validation. */
export type Route = {
  path: string
  mode: 'GET' | 'POST'
  schema?: z.ZodTypeAny
  /** Marks a body that carries credentials, so logging never echoes it. */
  secret?: boolean
  run: (input: any, input2?: any) => Promise<unknown>
}

/** Upper bound on any list query. */
export const MAX = 1000
export const id = z.string().min(1).max(80).regex(/^[A-Za-z0-9_-]+$/)
export const text = (limit: number) => z.string().max(limit)
export const rid = z.string().min(1).max(128).regex(/^[A-Za-z0-9._:-]+$/)
export const revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER)
export const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
export const addresses = z.array(z.string().max(1000)).max(100)
export const empty = z.object({}).strict()
export const accountId = z.object({ accountId: id }).strict()
export const secureBool = z.boolean()

export const accountInputSchema = z.object({
  email: text(320).min(1), displayName: text(120).min(1), imapHost: text(255).min(1), imapPort: z.number().int().min(1).max(65535),
  imapSecure: secureBool, smtpHost: text(255).min(1), smtpPort: z.number().int().min(1).max(65535), smtpSecure: secureBool,
  imapUsername: text(320).min(1), imapPassword: text(2000).min(1), smtpUsername: text(320).min(1), smtpPassword: text(2000).min(1),
}).strict()
