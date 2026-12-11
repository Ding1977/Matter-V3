import { describe, expect, it } from 'vitest'
import { checkInstallerBase } from './verify-installer-locales.ts'
import { flattenLocale } from './verify-locale-metadata.ts'

describe('verify-installer-locales', () => {
  it('accepts a base with all required keys', () => {
    const base = flattenLocale({
      installer: { title: 'Demo', next: 'Next', finish: 'Finish' },
    })
    expect(checkInstallerBase(base)).toEqual([])
  })

  it('reports a missing required key', () => {
    const base = flattenLocale({ installer: { title: 'Demo', next: 'Next' } })
    expect(checkInstallerBase(base)).toEqual(['missing required installer key installer.finish'])
  })
})
