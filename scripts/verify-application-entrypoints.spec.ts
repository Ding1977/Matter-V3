import { describe, expect, it } from 'vitest'
import { checkEntrypoints } from './verify-application-entrypoints.ts'

describe('verify-application-entrypoints', () => {
  it('accepts a main and bin entry', () => {
    expect(checkEntrypoints('p/package.json', { main: './lib/index.js', bin: { demo: './bin/demo.mjs' } }, () => true, () => '#!/usr/bin/env node')).toEqual([])
  })

  it('rejects a main outside the package', () => {
    expect(checkEntrypoints('p/package.json', { main: '../index.js' }, () => true)[0]).toContain('inside the package')
  })

  it('rejects a missing main', () => {
    expect(checkEntrypoints('p/package.json', { main: './lib/index.js' }, () => false)[0]).toContain('does not exist')
  })

  it('rejects a bin without a shebang', () => {
    expect(checkEntrypoints('p/package.json', { bin: './bin/demo.mjs' }, () => true, () => 'console.log(1)')[0]).toContain('shebang')
  })
})
