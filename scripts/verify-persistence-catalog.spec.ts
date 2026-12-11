import { describe, expect, it } from 'vitest'
import { checkPersistenceStores } from './verify-persistence-catalog.ts'

describe('verify-persistence-catalog', () => {
  it('accepts a valid store', () => {
    expect(checkPersistenceStores([{ name: 'sessions', format: 'jsonl' }])).toEqual([])
  })

  it('rejects an invalid store name', () => {
    expect(checkPersistenceStores([{ name: 'Sessions', format: 'jsonl' }])[0]).toContain('kebab-case')
  })

  it('rejects an invalid format', () => {
    expect(checkPersistenceStores([{ name: 'sessions', format: 'xml' }])[0]).toContain('format must be one of')
  })

  it('rejects duplicate stores', () => {
    expect(checkPersistenceStores([{ name: 'sessions', format: 'jsonl' }, { name: 'sessions', format: 'jsonl' }])[0]).toContain('duplicate store')
  })
})
