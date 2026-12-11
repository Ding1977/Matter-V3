import { describe, expect, it } from 'vitest'
import { checkWebBuild, entryAssets } from './verify-build-web.ts'

const index = '<script type="module" src="/assets/index-abc.js"></script>'
const assets = new Map([
  ['index.html', index],
  ['assets/index-abc.js', 'console.log("dsh-web")'],
])

describe('verify-build-web', () => {
  it('extracts the entry bundle', () => {
    expect(entryAssets(index)).toEqual(['/assets/index-abc.js'])
  })

  it('accepts a complete build', () => {
    expect(checkWebBuild(index, assets)).toEqual([])
  })

  it('rejects an index without an entry bundle', () => {
    expect(checkWebBuild('<html></html>', assets)[0]).toContain('does not reference an entry bundle')
  })

  it('rejects a missing bundle', () => {
    expect(checkWebBuild(index, new Map([['index.html', index]]))[0]).toContain('was not emitted')
  })

  it('rejects an empty bundle', () => {
    const empty = new Map([['assets/index-abc.js', '  ']])
    expect(checkWebBuild(index, empty)[0]).toContain('bundle is empty')
  })

  it('rejects a bundle without the app marker', () => {
    const other = new Map([['assets/index-abc.js', 'console.log("x")']])
    expect(checkWebBuild(index, other)[0]).toContain('dsh-web marker')
  })

  it('rejects an absolute path leak', () => {
    expect(checkWebBuild('/Users/me/dist/web/index.html', assets).join('\n')).toContain('absolute filesystem path')
  })
})
