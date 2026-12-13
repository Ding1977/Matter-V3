/**
 * HTTP adapter for the client section. It lets the desktop shell load real
 * host data from a local admin endpoint without a generated remote namespace.
 *
 * @module @matter/ui-settings-models/client/apply/http-source
 */

import type {
  ModelsSectionActions,
  ModelsSectionData,
  ModelsSectionSource,
} from "../contract/index.ts"

/** Options for the HTTP source. */
export interface HttpModelsSourceOptions {
  /** Base URL, without a trailing slash. */
  readonly baseUrl: string
  /** Fetch implementation; defaults to global fetch. */
  readonly fetch?: typeof globalThis.fetch
}

/** One action request body. */
type ActionBody =
  | { readonly kind: "set-provider-enabled"; readonly provider: string; readonly enabled: boolean }
  | { readonly kind: "patch-overlay"; readonly provider: string; readonly model: string; readonly edit: { readonly hidden?: boolean; readonly blocked?: boolean; readonly alias?: string } }
  | { readonly kind: "apply-serving"; readonly provider?: string }
  | { readonly kind: "refresh-balances" }

/** Build a source over one local HTTP endpoint. */
export function createHttpModelsSource(options: HttpModelsSourceOptions): ModelsSectionSource {
  const fetchImpl = options.fetch ?? globalThis.fetch
  const base = options.baseUrl.replace(/\/+$/, "")
  const post = async (body: ActionBody): Promise<void> => {
    const response = await fetchImpl(`${base}/action`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })
    if (!response.ok) throw new Error(`admin endpoint answered ${String(response.status)}`)
  }
  const actions: ModelsSectionActions = {
    setProviderEnabled: (provider, enabled) => post({ kind: "set-provider-enabled", provider, enabled }),
    patchOverlay: (provider, model, edit) => post({ kind: "patch-overlay", provider, model, edit }),
    applyServing: (provider) => post({ kind: "apply-serving", ...(provider === undefined ? {} : { provider }) }),
    refreshBalances: () => post({ kind: "refresh-balances" }),
  }
  return {
    async load(): Promise<ModelsSectionData> {
      const response = await fetchImpl(`${base}/snapshot`, { headers: { accept: "application/json" } })
      if (!response.ok) throw new Error(`admin endpoint answered ${String(response.status)}`)
      return await response.json() as ModelsSectionData
    },
    actions,
  }
}
