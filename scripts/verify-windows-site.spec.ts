import { describe, expect, it } from 'vitest'
import { checkWindowsSite } from './verify-windows-site.ts'

function site(overrides: Record<string, string> = {}): Map<string, string> {
  return new Map([
    ['index.html', '<a href="/docs/a.html">A</a>'],
    ['docs/a.html', '<a href="/index.html">home</a>'],
    ...Object.entries(overrides),
  ])
}

describe('verify-windows-site', () => {
  it('accepts a portable site', () => {
    expect(checkWindowsSite(site())).toEqual([])
  })

  it('rejects a missing index', () => {
    expect(checkWindowsSite(new Map([['docs/a.html', 'x']]))[0]).toContain('no index.html')
  })

  it('rejects case-insensitive collisions', () => {
    const files = site({ 'docs/A.html': 'x' })
    expect(checkWindowsSite(files).join('\n')).toContain('case-insensitive')
  })

  it('rejects a broken internal link', () => {
    const files = site({ 'index.html': '<a href="/docs/missing.html">x</a>' })
    expect(checkWindowsSite(files)[0]).toContain('does not resolve')
  })

  it('rejects backslash links', () => {
    const files = site({ 'index.html': '<a href="/docs\\a.html">x</a>' })
    expect(checkWindowsSite(files).join('\n')).toContain('backslash')
  })

  it('rejects absolute path leaks', () => {
    const files = site({ 'docs/a.html': '<a href="file:///C:/x">x</a>' })
    expect(checkWindowsSite(files).join('\n')).toContain('absolute filesystem path')
  })

  it('rejects reserved device names', () => {
    const files = site({ 'docs/con.html': 'x' })
    expect(checkWindowsSite(files).join('\n')).toContain('reserved on Windows')
  })

  it('rejects trailing dots in a segment', () => {
    const files = site({ 'docs/trailing.': 'x' })
    expect(checkWindowsSite(files).join('\n')).toContain('ends with a dot or space')
  })
})
