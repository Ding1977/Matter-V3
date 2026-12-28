import { BrowserError } from './errors.ts'

/** Search engines supported by the address bar. */
export const BROWSER_SEARCH_ENGINES = ['google', 'bing', 'duckduckgo', 'baidu'] as const
export type BrowserSearchEngine = (typeof BROWSER_SEARCH_ENGINES)[number]

export function isBrowserSearchEngine(value: unknown): value is BrowserSearchEngine {
  return typeof value === 'string' && (BROWSER_SEARCH_ENGINES as readonly string[]).includes(value)
}

const SEARCH_URLS: Readonly<Record<BrowserSearchEngine, (query: string) => string>> = {
  google: query => `https://www.google.com/search?q=${encodeURIComponent(query)}`,
  bing: query => `https://www.bing.com/search?q=${encodeURIComponent(query)}`,
  duckduckgo: query => `https://duckduckgo.com/?q=${encodeURIComponent(query)}`,
  baidu: query => `https://www.baidu.com/s?wd=${encodeURIComponent(query)}`,
}

const HOST_PORT = /^(?:[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+):\d+(?:[/?#]|$)/
const LOCALHOST_PORT = /^(?:localhost|127\.0\.0\.1|\[::1\]):\d+(?:[/?#]|$)/i
const MAX_ADDRESS_CHARS = 2_048

export interface ParseBrowserAddressOptions {
  readonly applicationOrigin?: string
  readonly searchEngine?: BrowserSearchEngine
}

export interface ParsedBrowserAddress {
  readonly kind: 'url' | 'search'
  readonly url: string
  /** True when the input was a host name without a scheme (normalized to HTTPS). */
  readonly normalizedOrigin: boolean
}

/** Only HTTP(S) pages are browser targets. Local files stay with DSH Document Preview. */
export function normalizeBrowserUrl(raw: string, options: ParseBrowserAddressOptions = {}): string {
  if (typeof raw !== 'string') throw new BrowserError('browser_url_rejected', 'The browser address must be a string.')
  if (raw.length === 0 || raw.length > MAX_ADDRESS_CHARS) {
    throw new BrowserError('browser_url_rejected', 'The browser address is empty or too long.')
  }
  if (/[\u0000-\u001f\u007f\s]/u.test(raw.trim())) {
    // Whitespace can be valid in a search phrase but not in a URL once a scheme is present.
    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw.trim())) {
      return normalizeBrowserUrl(raw.trim().replace(/\s+/g, ' '), { ...options, searchEngine: options.searchEngine ?? 'google' })
    }
    throw new BrowserError('browser_url_rejected', 'The browser address contains control or whitespace characters.')
  }
  const input = raw.trim()
  if (input.length === 0) throw new BrowserError('browser_url_rejected', 'The browser address is empty.')
  const hostPort = HOST_PORT.test(input) || LOCALHOST_PORT.test(input)
  const schemeMatch = hostPort ? null : /^([a-zA-Z][a-zA-Z0-9+.-]*:)/.exec(input)
  if (schemeMatch !== null) {
    const scheme = (schemeMatch[1] ?? '').toLowerCase()
    if (!scheme.startsWith('http:') && !scheme.startsWith('https:')) {
      throw new BrowserError('browser_url_rejected', `The browser only accepts HTTP(S) addresses; ${scheme} is not allowed.`)
    }
  }
  const candidate = schemeMatch === null ? `https://${input}` : input
  let parsed: URL
  try {
    parsed = new URL(candidate)
  } catch {
    throw new BrowserError('browser_url_rejected', 'The browser address is not a valid URL.')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new BrowserError('browser_url_rejected', 'The browser only accepts HTTP(S) addresses.')
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new BrowserError('browser_url_rejected', 'Credentials embedded in a browser address are not allowed.')
  }
  if (parsed.hostname.length === 0) throw new BrowserError('browser_url_rejected', 'The browser address has no host.')
  if (options.applicationOrigin !== undefined && parsed.origin === options.applicationOrigin) {
    throw new BrowserError('browser_url_rejected', 'The browser cannot open the DSH application origin.')
  }
  return parsed.href
}

/** Resolve address-bar input into a URL or a search URL. */
export function parseBrowserAddress(raw: string, options: ParseBrowserAddressOptions = {}): ParsedBrowserAddress {
  const input = typeof raw === 'string' ? raw.trim() : ''
  if (input.length === 0 || input.length > MAX_ADDRESS_CHARS) {
    throw new BrowserError('browser_url_rejected', 'The browser address is empty or too long.')
  }
  const hostPort = HOST_PORT.test(input) || LOCALHOST_PORT.test(input)
  const scheme = hostPort ? undefined : /^[a-zA-Z][a-zA-Z0-9+.-]*:/.exec(input)?.[0]?.toLowerCase()
  const looksLikeUrl = hostPort || scheme !== undefined || /^(?:localhost|127\.0\.0\.1|\[::1\]|(?:[a-z0-9-]+\.)+[a-z]{2,})(?::\d+)?(?:[/?#]|$)/i.test(input)
  if (looksLikeUrl) {
    try {
      const url = normalizeBrowserUrl(input, options)
      return { kind: 'url', url, normalizedOrigin: !/^https?:\/\//i.test(input) }
    } catch (error) {
      if (hostPort) throw error
      if (scheme !== undefined && !scheme.startsWith('http:') && !scheme.startsWith('https:')) throw error
      if (scheme !== undefined && (scheme.startsWith('http:') || scheme.startsWith('https:'))) throw error
      if (/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/i.test(input)) throw error
    }
  }
  if (input.length < 2 || /[\u0000-\u001f\u007f]/u.test(input)) {
    throw new BrowserError('browser_url_rejected', 'The browser address is not a valid URL or search phrase.')
  }
  const engine = options.searchEngine ?? 'google'
  if (!isBrowserSearchEngine(engine)) throw new BrowserError('browser_invalid_request', 'Unsupported search engine.')
  return { kind: 'search', url: SEARCH_URLS[engine](input), normalizedOrigin: false }
}

/** Origin for grant scoping; malformed URLs fail closed. */
export function originOf(url: string): string {
  try {
    return new URL(url).origin
  } catch {
    throw new BrowserError('browser_url_rejected', 'The page URL is invalid.')
  }
}

/** Orca `--expect-url` guard: scheme, host, path, query and fragment must match the exact URL. */
export function sameExpectedUrl(current: string, expected: string): boolean {
  try {
    const a = new URL(current)
    const b = new URL(expected)
    return a.protocol === b.protocol && a.hostname === b.hostname && a.port === b.port && a.pathname === b.pathname && a.search === b.search && a.hash === b.hash
  } catch {
    return false
  }
}

/** Validate and normalize an expected URL supplied by a tool argument. */
export function parseExpectUrl(value: string): string {
  return normalizeBrowserUrl(value)
}

export function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]'
}
