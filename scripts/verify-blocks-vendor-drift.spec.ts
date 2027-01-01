import { describe, expect, it } from 'vitest'
import { checkVendorDrift, type ModuleSet } from './verify-blocks-vendor-drift.ts'

const upstream = (): ModuleSet => new Map([
  ['spec.ts', 'export const BLOCK_TYPES = []\n'],
  ['ops.ts', 'export function applyBlockOps() {}\n'],
  ['index.ts', 'export * from "./spec.ts"\nexport * from "./ops.ts"\nexport * from "./compat.ts"\n'],
  ['compat.ts', 'export function parseStoredBlocks() {}\n'],
])

const vendor = (): ModuleSet => new Map([
  ['spec.ts', 'export const BLOCK_TYPES = []\n'],
  ['ops.ts', 'export function applyBlockOps() {}\n'],
  ['index.ts', 'export * from "./spec.ts"\nexport * from "./ops.ts"\n'],
])

describe('verify-blocks-vendor-drift', () => {
  it('accepts an exact copy that omits only intentionally absent modules', () => {
    expect(checkVendorDrift(upstream(), vendor())).toEqual([])
  })

  it('rejects a vendored module whose content drifted', () => {
    const drifted = new Map(vendor())
    drifted.set('ops.ts', 'export function applyBlockOps() { return 1 }\n')
    expect(checkVendorDrift(upstream(), drifted)).toEqual([
      'plugins/dsh-mail/src/vendor/blocks/ops.ts: content drifted from packages/storage/blocks/src/ops.ts',
    ])
  })

  it('rejects an upstream module that is neither vendored nor intentionally absent', () => {
    const extended = new Map(upstream())
    extended.set('theme.ts', 'export const theme = {}\n')
    expect(checkVendorDrift(extended, vendor()).join('\n'))
      .toContain('theme.ts: upstream module is neither vendored nor listed as intentionally absent')
  })

  it('rejects a vendored module with no upstream counterpart', () => {
    const extra = new Map(vendor())
    extra.set('legacy.ts', 'export const legacy = true\n')
    expect(checkVendorDrift(upstream(), extra).join('\n'))
      .toContain('legacy.ts: vendored module has no upstream counterpart')
  })

  it('rejects a reduced index that re-exports a module the vendor omits', () => {
    const broken = new Map(vendor())
    broken.set('index.ts', 'export * from "./spec.ts"\nexport * from "./compat.ts"\n')
    expect(checkVendorDrift(upstream(), broken).join('\n'))
      .toContain('re-exports compat.ts, which the vendor intentionally omits')
  })

  it('rejects a reduced index that re-exports a module the vendor does not contain', () => {
    const broken = new Map(vendor())
    broken.set('index.ts', 'export * from "./spec.ts"\nexport * from "./ops.ts"\nexport * from "./render-html.ts"\n')
    expect(checkVendorDrift(upstream(), broken).join('\n'))
      .toContain('re-exports render-html.ts, which the vendor does not contain')
  })

  it('fails when either side has no modules', () => {
    expect(checkVendorDrift(new Map(), vendor()).join('\n')).toContain('no modules found')
    expect(checkVendorDrift(upstream(), new Map()).join('\n')).toContain('no modules found')
  })
})
