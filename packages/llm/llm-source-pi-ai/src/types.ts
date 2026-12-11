/**
 * Minimal reader surface of `@earendil-works/pi-ai/providers/all`. Keeping the
 * reader injectable makes the source testable without installing pi-ai.
 *
 * @module @dsh/llm-source-pi-ai/types
 */

/** One chat model from the installed pi-ai catalog. */
export interface PiAiCatalogModel {
  /** Model id. */
  readonly id: string
  /** Upstream name. */
  readonly name: string
  /** Wire protocol. */
  readonly api: string
  /** Endpoint. */
  readonly baseUrl?: string
  /** Provider id. */
  readonly provider?: string
  /** Accepted input modalities. */
  readonly input?: readonly string[]
  /** Reference cost per million tokens. */
  readonly cost?: {
    readonly input: number
    readonly output: number
    readonly cacheRead?: number
    readonly cacheWrite?: number
  }
  /** Context capacity. */
  readonly contextWindow?: number
  /** Output cap. */
  readonly maxTokens?: number
  /** Whether the model reasons. */
  readonly reasoning?: boolean
  /** Map of thinking levels to wire values; `null` means unsupported. */
  readonly thinkingLevelMap?: Readonly<Record<string, string | null | undefined>>
  /** What the model produces; omission means chat. */
  readonly type?: string
  /** Model family. */
  readonly family?: string
  /** Release date. */
  readonly releaseDate?: string
  /** Request compatibility switches. */
  readonly compat?: Readonly<Record<string, unknown>>
}

/** One provider from the installed pi-ai catalog. */
export interface PiAiCatalogProvider {
  /** Provider id. */
  readonly id: string
  /** Display name. */
  readonly name: string
  /** Default endpoint. */
  readonly baseUrl?: string
  /** Credential environment names. */
  readonly authEnv?: readonly string[]
  /** Whether OAuth is available. */
  readonly oauth?: boolean
}

/** Read-only surface of the installed pi-ai generated catalog. */
export interface PiAiCatalogReader {
  /** Every installed provider, freshly constructed. */
  builtinProviders(): readonly PiAiCatalogProvider[]
  /** Chat models for one provider. */
  getBuiltinModels(provider: string): readonly PiAiCatalogModel[]
  /** Generation timestamp of the installed catalog files. */
  generatedAt(): string | undefined
}

/** Surface of `@earendil-works/pi-ai/providers/all` used by the reader adapter. */
export interface PiAiProvidersModule {
  /** Every installed provider, freshly constructed. */
  builtinProviders(): readonly PiAiCatalogProvider[]
  /** Chat models for one provider. */
  getBuiltinModels(provider: string): readonly PiAiCatalogModel[]
  /** Generation timestamp in epoch milliseconds. */
  getBuiltinModelDataGeneratedAt?(): number | undefined
}
