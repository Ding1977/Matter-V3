import { describe, expect, it } from 'vitest'
import { checkCliCommands, renderCliHelp } from './verify-cli-help.ts'

const commands = [
  { usage: 'demo run <task>', summary: 'Run one task and print its result.' },
  { usage: 'demo doctor', summary: 'Check the local environment.' },
]

describe('verify-cli-help', () => {
  it('accepts valid commands', () => {
    expect(checkCliCommands(commands)).toEqual([])
  })

  it('rejects a missing summary', () => {
    expect(checkCliCommands([{ usage: 'demo run' }])[0]).toContain('summary must be non-empty')
  })

  it('rejects duplicate usage', () => {
    expect(checkCliCommands([commands[0], commands[0]])[0]).toContain('duplicate command usage')
  })

  it('renders one section per command', () => {
    const text = renderCliHelp(commands)
    expect(text).toContain('## demo run <task>')
    expect(text).toContain('Check the local environment.')
  })
})
