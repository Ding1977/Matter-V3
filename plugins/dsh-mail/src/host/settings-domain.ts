/**
 * DSH storage-domain declaration for user-tunable mail cache settings.
 *
 * DSH 0.4 plugin practices keep durable plugin-owned data in the host storage
 * service. The settings record is tiny and schema-validated, so it lives in a
 * declared `dsh_mail` domain when the host provides `ctx.storageDomain`.
 * Mail bodies, attachments, drafts, send requests and the transactional audit
 * ledger stay in the plugin SQLite store: they need relational queries,
 * large blobs and audit writes in the same synchronous transaction as the
 * state change, which a change-emitting KV domain cannot provide. The
 * boundary and rationale are recorded in the package README and an Agent Note.
 */
import { defineDomain, domainTable, type Domain } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'

export const mailSettingsRecordSchema = z.strictObject({
  retentionDays: z.number().int().min(0).max(3650),
  maxAttachmentBytes: z.number().int().min(1024).max(32 * 1024 * 1024),
  remoteImagePolicy: z.enum(['block', 'allow']),
  aiEnabled: z.boolean(),
})
export type MailSettingsRecord = z.infer<typeof mailSettingsRecordSchema>

export const mailSettingsDomain = defineDomain({
  name: 'dsh_mail',
  version: 1,
  tables: {
    settings: domainTable<'cache', MailSettingsRecord>(mailSettingsRecordSchema),
  },
})
export type MailSettingsDomain = Domain<typeof mailSettingsDomain>
