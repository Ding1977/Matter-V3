import { describe, expect, it } from 'vitest'
import { checkVendorPackageName, findUpstreamResidue } from './verify-rescope-vendor.ts'

describe('verify-rescope-vendor', () => {
  it('accepts a fully rescoped import', () => {
    expect(findUpstreamResidue('src/index.ts', "import { Schema } from '@deepseek-ai/schemastery'")).toEqual([])
  })

  it('rejects a quoted upstream name', () => {
    expect(findUpstreamResidue('src/index.ts', "import 'cordis'")[0]).toContain('upstream name')
  })

  it('rejects an upstream scoped subpath', () => {
    expect(findUpstreamResidue('src/index.ts', 'import "x" from "@cordisjs/plugin-loader"')[0]).toContain('@cordisjs/plugin-loader')
  })

  it('rejects a cordis filename string only when quoted as the whole name', () => {
    expect(findUpstreamResidue('src/index.ts', "const file = 'cordis.yml'")).toEqual([])
  })

  it('rejects an upstream YAML plugin name', () => {
    expect(findUpstreamResidue('cordis.yml', 'plugins:\n  name: cordis\n')[0]).toContain('name: cordis')
  })

  it('accepts a scoped manifest name', () => {
    expect(checkVendorPackageName('package.json', '@deepseek-ai/cordis')).toEqual([])
  })

  it('rejects an unscoped manifest name', () => {
    expect(checkVendorPackageName('package.json', 'cordis')[0]).toContain('must be scoped')
  })
})
