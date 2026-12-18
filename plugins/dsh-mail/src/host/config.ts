import Schema from '@deepseek-ai/schemastery'

/** The only host configuration. Credentials never live in configuration. */
export interface Config {
  dataDir: string
  ownerId: string
  maxRequestBytes: number
}

export const DEFAULT_MAX_REQUEST_BYTES = 1024 * 1024
/** Base64 of the 32 MiB attachment ceiling plus JSON envelope overhead. */
export const MAX_REQUEST_BYTES = 48 * 1024 * 1024
export const OWNER_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

export const Config: Schema<Config> = Schema.object({
  dataDir: Schema.string().description('Local mail data directory. Defaults to the DSH data directory.'),
  ownerId: Schema.string().pattern(OWNER_ID_PATTERN).default('dsh-owner').description('Host-selected mailbox owner identity; never supplied by HTTP or a model.'),
  maxRequestBytes: Schema.number().min(1024).max(MAX_REQUEST_BYTES)
    .default(DEFAULT_MAX_REQUEST_BYTES)
    .description('Maximum owner HTTP request body. Attachment uploads require a larger value (up to 48 MiB).'),
})
