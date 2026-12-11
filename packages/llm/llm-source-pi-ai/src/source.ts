/**
 * pi-ai generated catalog as a zero-network `CatalogSource`.
 *
 * @module @dsh/llm-source-pi-ai/source
 */

import { createHash } from "node:crypto"
import {
  stableStringify,
  type CatalogProviderFacts,
  type CatalogSource,
  type CatalogSourceResult,
} from "@dsh/llm-catalog-kit"
import { normalizePiAiModel } from "./normalize.ts"
import type { PiAiCatalogProvider, PiAiCatalogReader, PiAiProvidersModule } from "./types.ts"

/**
 * Adapt the real pi-ai providers module to the injectable reader.
 * @param module - imported `@earendil-works/pi-ai/providers/all`.
 * @returns a reader with an ISO generation timestamp.
 */
export function readerFromPiAiModule(module: PiAiProvidersModule): PiAiCatalogReader {
  return {
    builtinProviders: () => module.builtinProviders(),
    getBuiltinModels: (provider: string) => module.getBuiltinModels(provider),
    generatedAt: () => {
      const millis = module.getBuiltinModelDataGeneratedAt?.()
      return millis === undefined ? undefined : new Date(millis).toISOString()
    },
  }
}

/** Provider facts for one installed catalog provider. */
function providerFactsOf(provider: PiAiCatalogProvider): CatalogProviderFacts {
  return {
    provider: provider.id,
    displayName: provider.name,
    ...(provider.baseUrl === undefined ? {} : { baseUrl: provider.baseUrl }),
    ...(provider.authEnv === undefined ? {} : { authEnv: provider.authEnv }),
    ...(provider.oauth === undefined ? {} : { oauth: provider.oauth }),
  }
}

/**
 * Build the pi-ai source over an installed catalog reader.
 * @param reader - surface of `@earendil-works/pi-ai/providers/all`.
 * @returns a source that reads only the installed package.
 */
export function createPiAiSource(reader: PiAiCatalogReader): CatalogSource {
  const providers = new Map(reader.builtinProviders().map((provider) => [provider.id, provider]))
  return {
    id: "pi-ai",
    supports: (provider: string) => providers.has(provider),
    listProviders: () => [...providers.values()].map(providerFactsOf),
    async snapshot(provider: string): Promise<CatalogSourceResult> {
      const facts = providers.get(provider)
      if (facts === undefined) {
        return { ok: false, applicable: false, error: "not a pi-ai catalog provider" }
      }
      const models = reader.getBuiltinModels(provider).map((model) => normalizePiAiModel(provider, model))
      const version = createHash("sha256")
        .update(stableStringify({
          generatedAt: reader.generatedAt() ?? "",
          facts: models.map((model) => model.factsHash).sort(),
        }))
        .digest("hex")
      return {
        ok: true,
        applicable: true,
        snapshot: {
          provider,
          source: "pi-ai",
          version,
          observedAt: new Date().toISOString(),
          providerFacts: providerFactsOf(facts),
          models,
        },
      }
    },
  }
}
