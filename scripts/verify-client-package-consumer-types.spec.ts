import { describe, expect, it } from 'vitest'
import { buildConsumerTsconfig, consumerSource } from './verify-client-package-consumer-types.ts'

describe('verify-client-package-consumer-types', () => {
  it('generates a namespace consumer', () => {
    expect(consumerSource('@demo/client')).toContain("from '@demo/client'")
  })

  it('maps the package to its client entry under NodeNext', () => {
    const config = buildConsumerTsconfig('@demo/client', '/p/src/client/apply/index.ts', '/tmp/consumer.ts') as {
      compilerOptions: { moduleResolution: string; jsx: string; paths: Record<string, string[]> }
    }
    expect(config.compilerOptions.moduleResolution).toBe('NodeNext')
    expect(config.compilerOptions.jsx).toBe('react-jsx')
    expect(config.compilerOptions.paths['@demo/client']).toEqual(['/p/src/client/apply/index.ts'])
  })
})
