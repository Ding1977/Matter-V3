import * as dns from 'node:dns'
import * as http from 'node:http'
import * as https from 'node:https'
import { BlockList, isIP } from 'node:net'
import { MailError } from '../domain/errors.ts'

/** Raster formats safe to render in an <img>; SVG and other active/media types are excluded. */
export const SAFE_REMOTE_IMAGE_TYPE = /^image\/(?:png|jpe?g|gif|webp|bmp|avif)$/i

const MAX_REMOTE_IMAGE_BYTES = 2 * 1024 * 1024
const REMOTE_IMAGE_TIMEOUT_MS = 8_000
const PROXY_ENV_KEYS = ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy'] as const

/** Private, loopback, link-local, metadata, multicast and reserved IPv4 ranges. */
function privateV4Ranges(): BlockList {
  const list = new BlockList()
  for (const [network, prefix] of [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
    ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
    ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
  ] as const) list.addSubnet(network, prefix, 'ipv4')
  return list
}

function ipv6Value(address: string): bigint | undefined {
  const raw = address.toLowerCase().split('%')[0] ?? ''
  if (raw === '') return undefined
  const parts = raw.split('::')
  if (parts.length > 2) return undefined
  const parseSide = (side: string): number[] => {
    if (side === '') return []
    return side.split(':').flatMap(part => {
      if (part.includes('.')) {
        const octets = part.split('.').map(Number)
        if (octets.length !== 4 || octets.some(octet => !Number.isInteger(octet) || octet < 0 || octet > 255)) return [Number.NaN]
        return [(octets[0]! << 8) | octets[1]!, (octets[2]! << 8) | octets[3]!]
      }
      const value = Number.parseInt(part, 16)
      return /^[0-9a-f]{1,4}$/.test(part) ? [value] : [Number.NaN]
    })
  }
  const left = parseSide(parts[0] ?? '')
  const right = parts.length === 2 ? parseSide(parts[1] ?? '') : []
  if (left.some(x => Number.isNaN(x)) || right.some(x => Number.isNaN(x))) return undefined
  const missing = 8 - left.length - right.length
  if (parts.length === 2 ? missing < 1 : missing !== 0) return undefined
  const words = [...left, ...Array.from({ length: missing }, () => 0), ...right]
  if (words.length !== 8) return undefined
  let value = 0n
  for (const word of words) value = (value << 16n) | BigInt(word)
  return value
}

function inIpv6Range(value: bigint, network: bigint, prefix: number): boolean {
  const shift = BigInt(128 - prefix)
  return (value >> shift) === (network >> shift)
}

const IPV6_RANGES: ReadonlyArray<readonly [bigint, number]> = [
  [0n, 96], // ::/96 IPv4-compatible and unspecified/loopback
  [0xffff00000000n, 96], // ::ffff:0:0/96 IPv4-mapped
  [0x0064ff9b000000000000000000000000n, 96], // 64:ff9b::/96 NAT64
  [0x0064ff9b000100000000000000000000n, 48], // 64:ff9b:1::/48 local NAT64
  [0x01000000000000000000000000000000n, 64], // 100::/64 discard
  [0x20010000000000000000000000000000n, 32], // 2001::/32 Teredo
  [0x20010010000000000000000000000000n, 28], // 2001:10::/28 ORCHID
  [0x20010db8000000000000000000000000n, 32], // 2001:db8::/32 documentation
  [0x20020000000000000000000000000000n, 16], // 2002::/16 6to4
  [0xfc000000000000000000000000000000n, 7], // fc00::/7 unique local
  [0xfe800000000000000000000000000000n, 10], // fe80::/10 link-local
  [0xff000000000000000000000000000000n, 8], // ff00::/8 multicast
]

/** True only for globally routable unicast addresses. Exposed for protocol tests. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address)
  if (family !== 4 && family !== 6) return false
  if (family === 4) return !privateV4Ranges().check(address, 'ipv4')
  // IPv4-mapped IPv6 addresses are conservatively rejected rather than decoded back to IPv4.
  if (address.toLowerCase().startsWith('::ffff:')) return false
  const value = ipv6Value(address)
  if (value === undefined) return false
  return !IPV6_RANGES.some(([network, prefix]) => inIpv6Range(value, network, prefix))
}

/** Accept only bounded HTTP(S) image URLs without credentials or unusual ports. */
export function validateRemoteImageUrl(raw: string): URL {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) throw new MailError('invalid_request', 'Remote image URL is invalid.')
  let url: URL
  try { url = new URL(raw) } catch { throw new MailError('invalid_request', 'Remote image URL is invalid.') }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new MailError('invalid_request', 'Only HTTP(S) remote images are supported.')
  if (url.username !== '' || url.password !== '') throw new MailError('invalid_request', 'Remote image URL must not include credentials.')
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) throw new MailError('invalid_request', 'Remote image host is not allowed.')
  if (isIP(host) !== 0 && !isPublicAddress(host)) throw new MailError('invalid_request', 'Remote image host is not public.')
  if (url.port !== '' && url.port !== '80' && url.port !== '443') throw new MailError('invalid_request', 'Remote image port is not allowed.')
  return url
}

/** Extract the original blocked image URLs preserved by the sanitizer. */
export function blockedImageSources(html: string): string[] {
  const sources: string[] = []
  const seen = new Set<string>()
  const decode = (value: string): string => value
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
  for (const match of html.matchAll(/data-blocked-src="([^"]*)"/g)) {
    const source = decode(match[1] ?? '').trim()
    if (!/^https?:\/\//i.test(source) || seen.has(source)) continue
    seen.add(source)
    sources.push(source)
  }
  return sources
}

function proxyEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const key of PROXY_ENV_KEYS) {
    const value = process.env[key]
    if (value !== undefined) env[key] = value
  }
  return env
}

/** Match one host against a NO_PROXY entry with optional port and leading-dot suffix semantics. */
function bypassesProxy(hostname: string, port: string, entry: string): boolean {
  const normalized = entry.trim().toLowerCase()
  if (!normalized) return false
  if (normalized === '*') return true
  let hostPart = normalized
  let portPart = ''
  if (normalized.startsWith('[')) {
    const end = normalized.indexOf(']')
    if (end > 0) {
      hostPart = normalized.slice(1, end)
      if (normalized[end + 1] === ':') portPart = normalized.slice(end + 2)
    }
  } else {
    const firstColon = normalized.indexOf(':')
    if (firstColon > -1 && normalized.indexOf(':', firstColon + 1) === -1) {
      hostPart = normalized.slice(0, firstColon)
      portPart = normalized.slice(firstColon + 1)
    }
  }
  if (portPart && portPart !== port) return false
  const pattern = hostPart.replace(/^\[|\]$/g, '').replace(/^\./, '')
  if (!pattern) return false
  return hostname === pattern || hostname.endsWith(`.${pattern}`)
}

/**
 * Resolve the configured HTTP(S) proxy for one remote URL. Only HTTP(S) proxy
 * URLs are usable by this transport; unsupported schemes behave as direct,
 * matching DSH's proxy policy. NO_PROXY is applied here, and the transport does
 * not ask Node to route by environment variables a second time.
 */
export function remoteImageProxyUrl(url: URL, env: NodeJS.ProcessEnv = process.env): URL | undefined {
  const raw = (url.protocol === 'https:'
    ? env.https_proxy?.trim() || env.HTTPS_PROXY?.trim()
    : env.http_proxy?.trim() || env.HTTP_PROXY?.trim()) ?? ''
  if (!raw) return undefined
  let proxy: URL
  try { proxy = new URL(raw) } catch { return undefined }
  if (proxy.protocol !== 'http:' && proxy.protocol !== 'https:') return undefined
  const noProxy = env.no_proxy?.trim() || env.NO_PROXY?.trim() || ''
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  const port = url.port === '' ? (url.protocol === 'https:' ? '443' : '80') : url.port
  for (const entry of noProxy.split(',')) {
    if (bypassesProxy(hostname, port, entry)) return undefined
  }
  return proxy
}

/** Whether the configured environment routes this URL through a supported proxy. */
export function remoteImageUsesProxy(url: URL, env: NodeJS.ProcessEnv = process.env): boolean {
  return remoteImageProxyUrl(url, env) !== undefined
}

async function resolvePublicAddress(hostname: string, deadline: number): Promise<string> {
  const remaining = Math.max(1, deadline - Date.now())
  let timer: ReturnType<typeof setTimeout> | undefined
  type LookupResult = Array<{ address: string; family: number }>
  let entries: LookupResult
  try {
    entries = await Promise.race([
      dns.promises.lookup(hostname, { all: true, verbatim: true }) as Promise<LookupResult>,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new MailError('unavailable', 'The remote image host took too long to resolve.')), remaining)
        timer.unref?.()
      }),
    ])
  } catch (error) {
    if (error instanceof MailError) throw error
    throw new MailError('unavailable', 'The remote image host could not be resolved.')
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
  if (!Array.isArray(entries) || entries.length === 0) throw new MailError('unavailable', 'The remote image host did not resolve.')
  if (entries.some(entry => typeof entry.address !== 'string' || !isPublicAddress(entry.address))) {
    throw new MailError('invalid_request', 'Remote image host resolves to a private address.')
  }
  const ipv4 = entries.find(entry => entry.family === 4)
  const selected = ipv4 ?? entries[0]
  if (!selected) throw new MailError('unavailable', 'The remote image host did not resolve.')
  return selected.address
}

function urlHost(host: string, port: string, defaultPort: string): string {
  const bracketed = isIP(host) === 6 ? `[${host}]` : host
  return port === '' || port === defaultPort ? bracketed : `${bracketed}:${port}`
}

function proxyAuthorization(proxy: URL): Record<string, string> {
  if (proxy.username === '' && proxy.password === '') return {}
  const credentials = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`
  return { 'Proxy-Authorization': `Basic ${Buffer.from(credentials).toString('base64')}` }
}

export interface RemoteImageResult {
  contentType: string
  bytes: Buffer
}

/**
 * Fetch one remote image into memory only. No disk cache, bounded size and
 * timeout. URL/host rules are validated, DNS answers are checked and pinned to
 * a public IP before connecting (including through an HTTP proxy), HTTPS keeps
 * the original SNI/Host, and the DSH-configured HTTP(S)_PROXY / NO_PROXY policy
 * is honored by this transport directly.
 */
export function secureFetchRemoteImage(
  rawUrl: string,
  limits: { maxBytes?: number; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<RemoteImageResult> {
  const maxBytes = limits.maxBytes ?? MAX_REMOTE_IMAGE_BYTES
  const timeoutMs = typeof limits.timeoutMs === 'number' && Number.isFinite(limits.timeoutMs) && limits.timeoutMs > 0
    ? limits.timeoutMs
    : REMOTE_IMAGE_TIMEOUT_MS
  const deadline = Date.now() + timeoutMs
  return fetchRemoteImageOnce(validateRemoteImageUrl(rawUrl), maxBytes, deadline, 3, limits.signal)
}

async function fetchRemoteImageOnce(url: URL, maxBytes: number, deadline: number, redirectsLeft: number, externalSignal?: AbortSignal): Promise<RemoteImageResult> {
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  const pinned = await resolvePublicAddress(hostname, deadline)
  const env = proxyEnvironment()
  const proxy = remoteImageProxyUrl(url, env)
  const agent = url.protocol === 'https:'
    ? new https.Agent({ keepAlive: false, ...(proxy ? { proxyEnv: { HTTPS_PROXY: proxy.href } } : {}) })
    : new http.Agent({ keepAlive: false })
  const remaining = Math.max(1, deadline - Date.now())
  const timeoutSignal = AbortSignal.timeout(remaining)
  const signal = externalSignal ? AbortSignal.any([externalSignal, timeoutSignal]) : timeoutSignal
  return new Promise((resolve, reject) => {
    let finished = false
    const fail = (error: MailError): void => {
      if (finished) return
      finished = true
      agent.destroy()
      reject(error)
    }
    const finish = (result: RemoteImageResult): void => {
      if (finished) return
      finished = true
      agent.destroy()
      resolve(result)
    }
    const commonHeaders = {
      'Accept': 'image/*;q=0.9,*/*;q=0.1',
      'User-Agent': 'dsh-mail/0.1',
    }
    const handleResponse = (response: http.IncomingMessage): void => {
      if (finished) { response.resume(); return }
      const status = response.statusCode ?? 0
      if ([301, 302, 303, 307, 308].includes(status)) {
        const location = response.headers.location
        response.resume()
        if (redirectsLeft <= 0 || typeof location !== 'string' || location.length === 0 || location.length > 2048) {
          fail(new MailError('unavailable', 'The remote image redirected too many times.'))
          return
        }
        let next: URL
        try { next = validateRemoteImageUrl(new URL(location, url).toString()) }
        catch (error) { fail(error instanceof MailError ? error : new MailError('invalid_request', 'Remote image redirect is invalid.')); return }
        finished = true
        fetchRemoteImageOnce(next, maxBytes, deadline, redirectsLeft - 1, externalSignal)
          .then(result => { agent.destroy(); resolve(result) }, error => { agent.destroy(); reject(error instanceof MailError ? error : new MailError('unavailable', 'The remote image could not be loaded.')) })
        return
      }
      if (status !== 200) {
        response.resume()
        fail(new MailError('unavailable', 'The remote image could not be loaded.'))
        return
      }
      const contentType = String(response.headers['content-type'] ?? '').split(';', 1)[0]?.trim().toLowerCase() ?? ''
      if (!SAFE_REMOTE_IMAGE_TYPE.test(contentType)) {
        response.destroy()
        fail(new MailError('invalid_request', 'Remote response is not a supported image.'))
        return
      }
      const declared = Number(response.headers['content-length'])
      if (Number.isFinite(declared) && declared > maxBytes) {
        response.destroy()
        fail(new MailError('invalid_request', 'Remote image exceeds the size limit.'))
        return
      }
      const chunks: Buffer[] = []
      let total = 0
      response.on('data', (chunk: Buffer) => {
        total += chunk.length
        if (total > maxBytes) {
          response.destroy()
          fail(new MailError('invalid_request', 'Remote image exceeds the size limit.'))
          return
        }
        chunks.push(chunk)
      })
      response.on('end', () => {
        if (finished) return
        if (total === 0) { fail(new MailError('invalid_request', 'Remote image is empty.')); return }
        finish({ contentType, bytes: Buffer.concat(chunks) })
      })
      response.on('error', () => fail(new MailError('unavailable', 'The remote image could not be loaded.')))
    }
    let request: http.ClientRequest
    try {
      if (url.protocol === 'https:') {
        request = https.request({
          hostname: pinned,
          port: url.port === '' ? 443 : Number(url.port),
          path: `${url.pathname}${url.search}`,
          method: 'GET',
          headers: { ...commonHeaders, Host: url.host },
          servername: hostname,
          agent,
          signal,
        }, handleResponse)
      } else if (proxy) {
        const proxyHost = proxy.hostname.replace(/^\[|\]$/g, '')
        const proxyClient = proxy.protocol === 'https:' ? https : http
        const targetPath = `http://${urlHost(pinned, url.port, '80')}${url.pathname}${url.search}`
        request = proxyClient.request({
          hostname: proxyHost,
          port: proxy.port === '' ? (proxy.protocol === 'https:' ? 443 : 80) : Number(proxy.port),
          path: targetPath,
          method: 'GET',
          headers: { ...commonHeaders, ...proxyAuthorization(proxy), Host: url.host },
          agent,
          signal,
        }, handleResponse)
      } else {
        request = http.request({
          hostname: pinned,
          port: url.port === '' ? 80 : Number(url.port),
          path: `${url.pathname}${url.search}`,
          method: 'GET',
          headers: { ...commonHeaders, Host: url.host },
          agent,
          signal,
        }, handleResponse)
      }
    } catch (error) {
      agent.destroy()
      reject(error instanceof MailError ? error : new MailError('unavailable', 'The remote image could not be loaded.'))
      return
    }
    request.setTimeout(remaining, () => {
      fail(new MailError('unavailable', 'The remote image request timed out.'))
      request.destroy()
    })
    request.on('error', (error: unknown) => {
      if (signal.aborted) {
        fail(new MailError('unavailable', externalSignal?.aborted ? 'The remote image request was cancelled.' : 'The remote image request timed out.'))
      } else {
        fail(error instanceof MailError ? error : new MailError('unavailable', 'The remote image could not be loaded.'))
      }
    })
    request.end()
  })
}
