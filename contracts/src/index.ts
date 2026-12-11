/** One model entry in the provider contract. */
export interface ProviderModelContract {
  id: string
  label: string
  contextWindow: number
  maxOutput: number
  deprecated?: boolean
}

/** One provider entry in the provider contract. */
export interface ProviderContract {
  id: string
  label: string
  models: ProviderModelContract[]
}

/** The versioned payload stored in `data/providers.json`. */
export interface ProviderDataContract {
  version: string
  providers: ProviderContract[]
}

/** Contract version this declaration set describes. */
export const CONTRACT_VERSION = '1'
