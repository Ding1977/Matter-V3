import { isMain } from './lib/cli.ts'
import { runCatalogArtifact } from './lib/catalog-specs.ts'

const GATE = 'verify-workflow-guest'
const SOURCE = 'workflow-guest.json'
const OUTPUT = 'workflow-guest.ts'

/** One workflow guest handler. */
export interface WorkflowHandler {
  name?: unknown
  input?: unknown
  output?: unknown
}

/** Workflow guest source. */
export interface WorkflowGuest {
  guest?: unknown
  version?: unknown
  handlers?: WorkflowHandler[]
}

/** Validate the workflow guest source. */
export function checkWorkflowGuest(guest: WorkflowGuest): string[] {
  const errors: string[] = []
  if (typeof guest.guest !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(guest.guest)) {
    errors.push('guest must be kebab-case')
  }
  if (typeof guest.version !== 'number' || !Number.isInteger(guest.version) || guest.version < 1) {
    errors.push('version must be a positive integer')
  }
  if (!Array.isArray(guest.handlers) || guest.handlers.length === 0) {
    errors.push('handlers must be a non-empty array')
    return errors
  }
  const names = new Set<string>()
  for (const handler of guest.handlers) {
    const name = typeof handler.name === 'string' ? handler.name : ''
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) errors.push(`handler ${JSON.stringify(handler.name)} must be kebab-case`)
    if (names.has(name)) errors.push(`duplicate handler ${name}`)
    names.add(name)
    if (typeof handler.input !== 'string' || handler.input.trim() === '') errors.push(`handler ${name}: input must be non-empty`)
    if (typeof handler.output !== 'string' || handler.output.trim() === '') errors.push(`handler ${name}: output must be non-empty`)
  }
  return errors
}

/** Render the generated guest source. */
export function renderWorkflowGuest(guest: WorkflowGuest): string {
  const handlers = Array.isArray(guest.handlers)
    ? guest.handlers.map(handler => `'${String(handler.name ?? '')}'`).join(', ')
    : ''
  return [
    `// Generated from ${SOURCE}; do not edit.`,
    'export const workflowGuest = {',
    `  guest: '${String(guest.guest ?? '')}',`,
    `  version: ${String(guest.version ?? 0)},`,
    `  handlers: [${handlers}],`,
    '} as const',
    '',
  ].join('\n')
}

/** Run the gate. */
export function run(): never {
  return runCatalogArtifact({
    gate: GATE,
    lane: 'workflow guest',
    source: SOURCE,
    output: OUTPUT,
    check: checkWorkflowGuest,
    render: renderWorkflowGuest,
  })
}

if (isMain(import.meta.url)) run()
