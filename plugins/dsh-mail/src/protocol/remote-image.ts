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

/** Private, loopback, link-local, metadata, multicast and reserved address ranges. */
function privateRanges(): BlockList {
  const list = new BlockList()
  for (const [network, prefix] of [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
    ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
    ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
  ] as const) list.addSubnet(network, prefix, 'ipv4')
  for (const [network, prefix] of [
    ['::', 128], ['::1', 128], ['100::', 64], ['2001:db8::', 32],
    ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
  ] as const) list.addSubnet(network, prefix, 'ipv6')
  return list
}

/** True only for globally routable unicast addresses. Exposed for protocol tests. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address)
  if (family !== 4 && family !== 6) return false
  // IPv4-mapped IPv6 addresses are conservatively rejected rather than decoded back to IPv4.
  if (family === 6 && address.toLowerCase().startsWith('::ffff:')) return false
  return !privateRanges().check(address, family === 4 ? 'ipv4' : 'ipv6')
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

/** Match Node's scheme proxy variable and a conservative NO_PROXY domain/port check. */
export function remoteImageUsesProxy(url: URL, env: NodeJS.ProcessEnv = process.env): boolean {
  const proxy = (url.protocol === 'https:'
    ? env.https_proxy?.trim() || env.HTTPS_PROXY?.trim()
    : env.http_proxy?.trim() || env.HTTP_PROXY?.trim()) ?? ''
  if (!proxy) return false
  const noProxy = env.no_proxy?.trim() || env.NO_PROXY?.trim() || ''
  if (!noProxy) return true
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  const port = url.port === '' ? (url.protocol === 'https:' ? '443' : '80') : url.port
  for (const rawEntry of noProxy.split(',')) {
    const entry = rawEntry.trim().toLowerCase()
    if (!entry) continue
    if (entry === '*') return false
    let hostPart = entry
    let portPart = ''
    if (entry.startsWith('[')) {
      const end = entry.indexOf(']')
      if (end > 0) {
        hostPart = entry.slice(1, end)
        if (entry[end + 1] === ':') portPart = entry.slice(end + 2)
      }
    } else {
      const firstColon = entry.indexOf(':')
      if (firstColon > -1 && entry.indexOf(':', firstColon + 1) === -1) {
        hostPart = entry.slice(0, firstColon)
        portPart = entry.slice(firstColon + 1)
      }
    }
    if (portPart && portPart !== port) continue
    const pattern = hostPart.replace(/^\./, '')
    if (!pattern) continue
    if (hostname === pattern || hostname.endsWith(`.${pattern}`)) return false
  }
  return true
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

export interface RemoteImageResult {
  contentType: string
  bytes: Buffer
}

/**
 * Fetch one remote image into memory only. No disk cache, bounded size and
 * timeout. URL/host rules are validated, DNS answers are checked before use,
 * and HTTPS connections pin the validated public IP while keeping the original
 * SNI/Host. The host's configured HTTP(S)_PROXY (published by DSH into the
 * process environment) is honored by Node's built-in proxy support.
 */
export function secureFetchRemoteImage(rawUrl: string, limits: { maxBytes?: number; timeoutMs?: number } = {}): Promise<RemoteImageResult> {
  const maxBytes = limits.maxBytes ?? MAX_REMOTE_IMAGE_BYTES
  const timeoutMs = typeof limits.timeoutMs === 'number' && Number.isFinite(limits.timeoutMs) && limits.timeoutMs > 0
    ? limits.timeoutMs
    : REMOTE_IMAGE_TIMEOUT_MS
  const deadline = Date.now() + timeoutMs
  return fetchRemoteImageOnce(validateRemoteImageUrl(rawUrl), maxBytes, deadline, 3)
}

async function fetchRemoteImageOnce(url: URL, maxBytes: number, deadline: number, redirectsLeft: number): Promise<RemoteImageResult> {
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  const pinned = await resolvePublicAddress(hostname, deadline)
  const env = proxyEnvironment()
  const proxied = remoteImageUsesProxy(url, env)
  // HTTPS pins the validated IP even through CONNECT (SNI/Host stay the original
  // hostname). Proxied plain HTTP keeps the hostname because Node's built-in proxy
  // path requires Host to match request authority; it was still DNS-validated above.
  const connectHost = proxied && url.protocol === 'http:' ? hostname : pinned
  const agentOptions = { keepAlive: false, proxyEnv: env }
  const agent = url.protocol === 'https:' ? new https.Agent(agentOptions) : new http.Agent(agentOptions)
  const client = url.protocol === 'https:' ? https : http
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
    const remaining = Math.max(1, deadline - Date.now())
    const signal = AbortSignal.timeout(remaining)
    let request: http.ClientRequest
    try {
      request = client.request({
        protocol: url.protocol,
        hostname: connectHost,
        port: url.port === '' ? (url.protocol === 'https:' ? 443 : 80) : Number(url.port),
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        headers: {
          'Accept': 'image/*;q=0.9,*/*;q=0.1',
          'User-Agent': 'dsh-mail/0.1',
          ...(connectHost === hostname ? {} : { Host: url.host }),
        },
        ...(url.protocol === 'https:' ? { servername: hostname } : {}),
        agent,
        signal,
      }, response => {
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
          fetchRemoteImageOnce(next, maxBytes, deadline, redirectsLeft - 1)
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
      })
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
      if (signal.aborted) fail(new MailError('unavailable', 'The remote image request timed out.'))
      else fail(error instanceof MailError ? error : new MailError('unavailable', 'The remote image could not be loaded.'))
    })
    request.end()
  })
}
