import { describe, expect, it } from 'vitest'
import { checkProviderData, type ProviderData } from './verify-provider-data.ts'

function data(overrides: Partial<ProviderData> = {}): ProviderData {
  return {
    version: '1',
    providers: [{
      id: 'deepseek',
      label: 'DeepSeek',
      models: [{ id: 'deepseek-chat', label: 'Chat', contextWindow: 128000, maxOutput: 8192 }],
    }],
    ...overrides,
  }
}

describe('verify-provider-data', () => {
  it('accepts valid provider metadata', () => {
    expect(checkProviderData(data())).toEqual([])
  })

  it('rejects a missing version', () => {
    expect(checkProviderData(data({ version: '' }))[0]).toContain('version')
  })

  it('rejects an empty provider list', () => {
    expect(checkProviderData({ version: '1', providers: [] })[0]).toContain('non-empty array')
  })

  it('rejects a non-kebab provider id', () => {
    expect(checkProviderData(data({ providers: [{ id: 'Deep_Seek', label: 'x', models: [] }] }))[0])
      .toContain('kebab-case')
  })

  it('rejects duplicate providers', () => {
    const provider = { id: 'deepseek', label: 'DeepSeek', models: [{ id: 'm', label: 'M', contextWindow: 1, maxOutput: 1 }] }
    expect(checkProviderData(data({ providers: [provider, provider] })).join('\n')).toContain('duplicate provider deepseek')
  })

  it('rejects duplicate model ids across providers', () => {
    const provider = (id: string) => ({
      id,
      label: id,
      models: [{ id: 'shared', label: 'S', contextWindow: 10, maxOutput: 5 }],
    })
    expect(checkProviderData(data({ providers: [provider('a'), provider('b')] })).join('\n'))
      .toContain('duplicate model id shared')
  })

  it('rejects a maxOutput above the context window', () => {
    const providers = [{ id: 'a', label: 'A', models: [{ id: 'm', label: 'M', contextWindow: 10, maxOutput: 11 }] }]
    expect(checkProviderData(data({ providers }))[0]).toContain('maxOutput exceeds contextWindow')
  })

  it('rejects non-integer limits', () => {
    const providers = [{ id: 'a', label: 'A', models: [{ id: 'm', label: 'M', contextWindow: 1.5, maxOutput: 1 }] }]
    expect(checkProviderData(data({ providers }))[0]).toContain('contextWindow must be a positive integer')
  })

  it('rejects a non-boolean deprecation flag', () => {
    const providers = [{
      id: 'a',
      label: 'A',
      models: [{ id: 'm', label: 'M', contextWindow: 10, maxOutput: 5, deprecated: 'yes' }],
    }]
    expect(checkProviderData(data({ providers }))[0]).toContain('deprecated must be a boolean')
  })
})
