import { isMain } from './lib/cli.ts'
import { runCatalogArtifact } from './lib/catalog-specs.ts'

const GATE = 'verify-cordis-api'
const SOURCE = 'cordis-api.json'
const OUTPUT = 'cordis-api.md'

/** One API method. */
export interface ApiMethod {
  name?: unknown
  signature?: unknown
}

/** One API context. */
export interface ApiContext {
  name?: unknown
  methods?: ApiMethod[]
}

/** Cordis API source. */
export interface CordisApi {
  contexts?: ApiContext[]
}

/** Validate the Cordis API source. */
export function checkCordisApi(api: CordisApi): string[] {
  const errors: string[] = []
  if (!Array.isArray(api.contexts) || api.contexts.length === 0) {
    errors.push('contexts must be a non-empty array')
    return errors
  }
  const contextNames = new Set<string>()
  for (const context of api.contexts) {
    const name = typeof context.name === 'string' ? context.name : ''
    if (!/^[A-Z][A-Za-z0-9]*$/.test(name)) errors.push(`context ${JSON.stringify(context.name)} must be PascalCase`)
    if (contextNames.has(name)) errors.push(`duplicate context ${name}`)
    contextNames.add(name)
    if (!Array.isArray(context.methods) || context.methods.length === 0) {
      errors.push(`context ${name}: methods must be a non-empty array`)
      continue
    }
    const methods = new Set<string>()
    for (const method of context.methods) {
      const methodName = typeof method.name === 'string' ? method.name : ''
      if (!/^[a-z][A-Za-z0-9]*$/.test(methodName)) errors.push(`context ${name}: method ${JSON.stringify(method.name)} must be camelCase`)
      if (methods.has(methodName)) errors.push(`context ${name}: duplicate method ${methodName}`)
      methods.add(methodName)
      const signature = typeof method.signature === 'string' ? method.signature : ''
      if (!signature.includes('(') || !signature.includes(')')) {
        errors.push(`context ${name}: method ${methodName}: signature must include parameter parentheses`)
      }
    }
  }
  return errors
}

/** Render the Cordis API reference. */
export function renderCordisApi(api: CordisApi): string {
  const blocks: string[] = []
  for (const context of api.contexts ?? []) {
    blocks.push(`## ${String(context.name ?? '')}`, '', '| Method | Signature |', '|---|---|')
    for (const method of context.methods ?? []) {
      blocks.push(`| \`${String(method.name ?? '')}\` | \`${String(method.signature ?? '')}\` |`)
    }
    blocks.push('')
  }
  return ['# Cordis API', '', `> Generated from ${SOURCE}; do not edit.`, '', ...blocks].join('\n')
}

/** Run the gate. */
export function run(): never {
  return runCatalogArtifact({
    gate: GATE,
    lane: 'Cordis API',
    source: SOURCE,
    output: OUTPUT,
    check: checkCordisApi,
    render: renderCordisApi,
  })
}

if (isMain(import.meta.url)) run()
