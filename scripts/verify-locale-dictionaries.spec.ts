import { describe, expect, it } from 'vitest'
import {
  checkLocaleParity,
  checkLocaleValues,
  flattenLocale,
  placeholders,
  type LocaleDictionary,
} from './verify-locale-dictionaries.ts'

function dictionary(file: string, value: unknown): LocaleDictionary {
  return { file, values: flattenLocale(value) }
}

describe('verify-locale-dictionaries', () => {
  it('flattens nested dictionaries', () => {
    expect([...flattenLocale({ errors: { missing: 'x' }, save: 'y' }).entries()])
      .toEqual([['errors.missing', 'x'], ['save', 'y']])
  })

  it('extracts placeholders', () => {
    expect(placeholders('{count} of {total}')).toEqual(['count', 'total'])
  })

  it('accepts matching dictionaries', () => {
    const en = dictionary('en.json', { save: 'Save {name}', errors: { missing: 'Missing' } })
    const zh = dictionary('zh.json', { save: '保存 {name}', errors: { missing: '缺少' } })
    expect(checkLocaleParity(en, zh)).toEqual([])
  })

  it('rejects missing and extra keys', () => {
    const en = dictionary('en.json', { save: 'Save', extra: 'x' })
    const zh = dictionary('zh.json', { save: '保存', other: 'y' })
    const errors = checkLocaleParity(en, zh)
    expect(errors[0]).toContain('missing key extra')
    expect(errors[1]).toContain('extra key other')
  })

  it('rejects placeholder drift', () => {
    const en = dictionary('en.json', { save: 'Save {name}' })
    const zh = dictionary('zh.json', { save: '保存 {nombre}' })
    expect(checkLocaleParity(en, zh)[0]).toContain('placeholders')
  })

  it('rejects empty translations', () => {
    expect(checkLocaleValues(dictionary('zh.json', { save: ' ' }))[0]).toContain('empty translation')
  })
})
