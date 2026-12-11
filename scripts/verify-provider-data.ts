import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { root } from './lib/repo-files.ts'

const GATE = 'verify-provider-data'
const SOURCE = process.env.PROVIDER_DATA ?? 'data/providers.json'

/** One model entry in a provider's catalog. */
export interface ProviderModel {
  id?: unknown
  label?: unknown
  contextWindow?: unknown
  maxOutput?: unknown
  deprecated?: unknown
}

/** One provider entry in the committed metadata. */
export interface Provider {
  id?: unknown
  label?: unknown
  models?: unknown
}

/** The committed provider metadata document. */
export interface ProviderData {
  version?: unknown
  providers?: unknown
}

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const MODEL_ID = /^[a-z0-9][a-z0-9.-]*$/

/** Validate provider ids, model ids, limits, and global model uniqueness. */
export function checkProviderData(data: ProviderData): string[] {
  const errors: string[] = []
  if (typeof data.version !== 'string' || data.version.trim() === '') {
    errors.push('version must be a non-empty string')
  }
  if (!Array.isArray(data.providers) || data.providers.length === 0) {
    errors.push('providers must be a non-empty array')
    return errors
  }
  const providerIds = new Set<string>()
  const modelIds = new Set<string>()
  for (const raw of data.providers) {
    const provider = raw as Provider
    const id = typeof provider.id === 'string' ? provider.id : ''
    if (!KEBAB.test(id)) errors.push(`provider ${JSON.stringify(provider.id)} must be kebab-case`)
    if (providerIds.has(id)) errors.push(`duplicate provider ${id}`)
    providerIds.add(id)
    if (typeof provider.label !== 'string' || provider.label.trim() === '') {
      errors.push(`provider ${id || '(unknown)'}: label must be non-empty`)
    }
    if (!Array.isArray(provider.models) || provider.models.length === 0) {
      errors.push(`provider ${id || '(unknown)'}: models must be a non-empty array`)
      continue
    }
    for (const rawModel of provider.models) {
      const model = rawModel as ProviderModel
      const modelId = typeof model.id === 'string' ? model.id : ''
      if (!MODEL_ID.test(modelId)) errors.push(`provider ${id}: model ${JSON.stringify(model.id)} has an invalid id`)
      if (modelIds.has(modelId)) errors.push(`duplicate model id ${modelId} across providers`)
      modelIds.add(modelId)
      if (typeof model.label !== 'string' || model.label.trim() === '') {
        errors.push(`provider ${id}: model ${modelId || '(unknown)'} needs a label`)
      }
      const window = model.contextWindow
      const output = model.maxOutput
      if (typeof window !== 'number' || !Number.isInteger(window) || window <= 0) {
        errors.push(`provider ${id}: model ${modelId} contextWindow must be a positive integer`)
      }
      if (typeof output !== 'number' || !Number.isInteger(output) || output <= 0) {
        errors.push(`provider ${id}: model ${modelId} maxOutput must be a positive integer`)
      }
      if (typeof window === 'number' && typeof output === 'number' && output > window) {
        errors.push(`provider ${id}: model ${modelId} maxOutput exceeds contextWindow`)
      }
      if (model.deprecated !== undefined && typeof model.deprecated !== 'boolean') {
        errors.push(`provider ${id}: model ${modelId} deprecated must be a boolean`)
      }
    }
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  const path = isAbsolute(SOURCE) ? SOURCE : join(root, SOURCE)
  if (!existsSync(path)) {
    console.error(`${GATE}: ${SOURCE} absent; provider metadata lane skipped`)
    process.exit(2)
  }
  const data = JSON.parse(readFileSync(path, 'utf8')) as ProviderData
  return report(GATE, checkProviderData(data))
}

if (isMain(import.meta.url)) run()
