/**
 * Host configuration for `@matter/dsh-code-explainer`. No secrets live here:
 * the optional gateway key is read from the configured environment variable.
 */
import Schema from '@deepseek-ai/schemastery'

export type ModelMode = 'auto' | 'off'

export interface Config {
  enabled: boolean
  modelMode: ModelMode
  useDshModel: boolean
  gatewayUrl: string
  gatewayModel: string
  gatewayKeyEnv: string
  cacheDir: string
  maxFileBytes: number
  maxWorkspaceFiles: number
  maxBlocksPerFile: number
  dshModelTimeoutMs: number
  gatewayTimeoutMs: number
}

export const DEFAULT_CACHE_DIR = ''
export const DEFAULT_GATEWAY_URL = 'http://127.0.0.1:4320/v1'
export const DEFAULT_GATEWAY_KEY_ENV = 'MATTER_GATEWAY_KEY'
export const DEFAULT_MAX_FILE_BYTES = 262_144

export const Config: Schema<Config> = Schema.object({
  enabled: Schema.boolean().default(true).description('Enable the code explainer plugin.'),
  modelMode: Schema.union(['auto', 'off']).default('auto')
    .description('auto tries DSH LLM then the local gateway then rule fallback; off always uses the rule fallback (未接模型).'),
  useDshModel: Schema.boolean().default(true).description('Try the DSH configured LLM service first.'),
  gatewayUrl: Schema.string().default(DEFAULT_GATEWAY_URL)
    .description('OpenAI-compatible local model gateway base URL (defaults to the Matter gateway /v1 endpoint).'),
  gatewayModel: Schema.string().default('').description('Gateway model id; empty selects the first model listed by /v1/models.'),
  gatewayKeyEnv: Schema.string().default(DEFAULT_GATEWAY_KEY_ENV)
    .description('Environment variable holding the gateway bearer key; never stored in config or logs.'),
  cacheDir: Schema.string().default(DEFAULT_CACHE_DIR)
    .description('Disk cache directory; empty uses the DSH cache directory for dsh-code-explainer.'),
  maxFileBytes: Schema.number().min(1024).max(2_000_000).default(DEFAULT_MAX_FILE_BYTES)
    .description('Largest source file read and analyzed.'),
  maxWorkspaceFiles: Schema.number().min(10).max(500).default(180)
    .description('Largest number of files included in one structure map.'),
  maxBlocksPerFile: Schema.number().min(10).max(140).default(120)
    .description('Largest number of parsed blocks returned per file.'),
  dshModelTimeoutMs: Schema.number().min(1000).max(300_000).default(45_000)
    .description('Timeout for one DSH LLM explanation call.'),
  gatewayTimeoutMs: Schema.number().min(500).max(120_000).default(20_000)
    .description('Timeout for one local gateway probe/call.'),
})
