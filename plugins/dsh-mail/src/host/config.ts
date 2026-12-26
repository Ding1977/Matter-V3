import Schema from '@deepseek-ai/schemastery'

/** The only host configuration. Credentials never live in configuration. */
export interface Config {
  dataDir: string
  ownerId: string
  maxRequestBytes: number
  retentionDays: number
  maxAttachmentBytes: number
  remoteImagePolicy: 'block' | 'allow'
  aiEnabled: boolean
}

export const DEFAULT_RETENTION_DAYS = 30
export const DEFAULT_MAX_ATTACHMENT_BYTES = 32 * 1024 * 1024
export const DEFAULT_REMOTE_IMAGE_POLICY = 'block' as const
export const DEFAULT_AI_ENABLED = true

export const DEFAULT_MAX_REQUEST_BYTES = 48 * 1024 * 1024
/** Base64 of the 32 MiB attachment ceiling plus JSON envelope overhead. */
export const MAX_REQUEST_BYTES = 48 * 1024 * 1024
export const OWNER_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

export const Config: Schema<Config> = Schema.object({
  dataDir: Schema.string().description('Local mail data directory. Defaults to the DSH data directory.'),
  ownerId: Schema.string().pattern(OWNER_ID_PATTERN).default('dsh-owner').description('Host-selected mailbox owner identity; never supplied by HTTP or a model.'),
  maxRequestBytes: Schema.number().min(1024).max(MAX_REQUEST_BYTES)
    .default(DEFAULT_MAX_REQUEST_BYTES)
    .description('Maximum owner HTTP request body in bytes. The default (48 MiB) accommodates the 32 MiB attachment ceiling plus base64 and JSON overhead; lower values reject large uploads with HTTP 413.'),
  retentionDays: Schema.number().min(0).max(3650).default(DEFAULT_RETENTION_DAYS)
    .description('Default days to keep cached message bodies before pruning. Can also be changed in the plugin settings UI.'),
  maxAttachmentBytes: Schema.number().min(1024).max(DEFAULT_MAX_ATTACHMENT_BYTES).default(DEFAULT_MAX_ATTACHMENT_BYTES)
    .description('Default per-attachment cache and upload ceiling in bytes. Can also be changed in the plugin settings UI.'),
  remoteImagePolicy: Schema.union(['block', 'allow']).default(DEFAULT_REMOTE_IMAGE_POLICY)
    .description('Default remote-image policy; block never loads external images, allow uses the in-memory host proxy only.'),
  aiEnabled: Schema.boolean().default(DEFAULT_AI_ENABLED)
    .description('Default AI assistance switch. AI is only called on explicit user clicks.'),
})
