import { describe, expect, it } from 'vitest'
import { checkClientUiText } from './verify-client-ui-i18n.ts'

describe('verify-client-ui-i18n', () => {
  it('accepts locale keys in attributes and children', () => {
    const text = "const t = (k: string) => k\nexport const V = () => <button title={t('save')}>{t('save')}</button>\n"
    expect(checkClientUiText('a.tsx', text)).toEqual([])
  })

  it('rejects hardcoded JSX text', () => {
    expect(checkClientUiText('a.tsx', 'export const V = () => <button>Save</button>\n')[0]).toContain('hardcoded JSX text')
  })

  it('accepts generic arrow functions in plain .ts client modules', () => {
    const text = 'export const read = <T>(value: T): Promise<T> => Promise.resolve(value)\n'
    expect(checkClientUiText('a.ts', text)).toEqual([])
  })

  it('rejects a hardcoded title attribute', () => {
    expect(checkClientUiText('a.tsx', 'export const V = () => <button title="Save" />\n')[0]).toContain('hardcoded title')
  })

  it('allows punctuation-only JSX text', () => {
    expect(checkClientUiText('a.tsx', 'export const V = () => <span>·</span>\n')).toEqual([])
  })
})
