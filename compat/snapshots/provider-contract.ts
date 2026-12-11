import { CONTRACT_VERSION, type ProviderContract, type ProviderDataContract } from '../../contracts/src/index.ts'

/** Consumer snapshot pinned to the published provider contract. */
export const provider: ProviderContract = {
  id: 'deepseek',
  label: 'DeepSeek',
  models: [{ id: 'deepseek-chat', label: 'Chat', contextWindow: 131072, maxOutput: 8192 }],
}

/** The versioned payload the contract describes. */
export const payload: ProviderDataContract = { version: CONTRACT_VERSION, providers: [provider] }
