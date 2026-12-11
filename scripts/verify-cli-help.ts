import { isMain } from './lib/cli.ts'
import { runCatalogArtifact } from './lib/catalog-specs.ts'

const GATE = 'verify-cli-help'
const SOURCE = 'cli-help.json'
const OUTPUT = 'cli-help.md'

/** One CLI command shown in help output. */
export interface CliCommand {
  usage?: unknown
  summary?: unknown
}

/** Validate the CLI help source entries. */
export function checkCliCommands(commands: CliCommand[]): string[] {
  const errors: string[] = []
  const seen = new Set<string>()
  for (const command of commands) {
    const usage = typeof command.usage === 'string' ? command.usage : ''
    const summary = typeof command.summary === 'string' ? command.summary : ''
    if (usage.trim() === '') errors.push('command usage must be a non-empty string')
    if (summary.trim() === '') errors.push(`command ${usage || '(unknown)'}: summary must be non-empty`)
    if (seen.has(usage)) errors.push(`duplicate command usage ${usage}`)
    seen.add(usage)
  }
  return errors
}

/** Render CLI help from its structured source. */
export function renderCliHelp(commands: CliCommand[]): string {
  const blocks = commands.map(command => {
    const usage = typeof command.usage === 'string' ? command.usage : ''
    const summary = typeof command.summary === 'string' ? command.summary : ''
    return `## ${usage}\n\n${summary}`
  })
  return ['# CLI help', '', `> Generated from ${SOURCE}; do not edit.`, '', ...blocks, ''].join('\n')
}

/** Run the gate. */
export function run(): never {
  return runCatalogArtifact<{ commands?: CliCommand[] }>({
    gate: GATE,
    lane: 'CLI help',
    source: SOURCE,
    output: OUTPUT,
    check: value => (Array.isArray(value.commands) ? checkCliCommands(value.commands) : [`${SOURCE}: commands must be an array`]),
    render: value => renderCliHelp(value.commands ?? []),
  })
}

if (isMain(import.meta.url)) run()
