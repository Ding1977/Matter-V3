/** Webhook target validation shared by registration and dispatch-time DNS checks. */

import { lookup } from "node:dns/promises"
import { isIP } from "node:net"

/** Resolve a hostname to all of its addresses for one outbound webhook attempt. */
export type WebhookHostResolver = (hostname: string) => Promise<readonly string[]>

/** Deployment allowlist normalized to lowercase hostnames without brackets or trailing dots. */
export function normalizeWebhookAllowedHosts(hosts: readonly string[] | undefined): ReadonlySet<string> {
  const normalized = new Set<string>()
  for (const raw of hosts ?? []) {
    if (typeof raw !== "string") continue
    const host = normalizeWebhookHostname(raw)
    if (host !== "") normalized.add(host)
  }
  return normalized
}

/** Normalize one hostname for allowlist comparisons and IP classification. */
export function normalizeWebhookHostname(raw: string): string {
  const trimmed = raw.trim().toLowerCase().replace(/\.+$/, "")
  return trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed
}

function isPublicIpv4(ip: string): boolean {
  const parts = ip.split(".").map(Number)
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return false
  const [a, b, c] = parts as [number, number, number, number]
  if (a === 0 || a === 10 || a === 127) return false
  if (a === 100 && b >= 64 && b <= 127) return false
  if (a === 169 && b === 254) return false
  if (a === 172 && b >= 16 && b <= 31) return false
  if (a === 192 && b === 168) return false
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false
  if (a === 192 && b === 88 && c === 99) return false
  if (a === 198 && (b === 18 || b === 19)) return false
  if (a === 198 && b === 51 && c === 100) return false
  if (a === 203 && b === 0 && c === 113) return false
  if (a >= 224) return false
  return true
}

function parseIpv6(input: string): readonly number[] | undefined {
  let text = input.toLowerCase()
  const zone = text.indexOf("%")
  if (zone >= 0) text = text.slice(0, zone)
  let suffix: number[] = []
  if (text.includes(".")) {
    const colon = text.lastIndexOf(":")
    if (colon < 0) return undefined
    const v4 = text.slice(colon + 1).split(".").map(Number)
    if (v4.length !== 4 || v4.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return undefined
    suffix = [((v4[0] as number) << 8) | (v4[1] as number), ((v4[2] as number) << 8) | (v4[3] as number)]
    text = text.slice(0, colon)
  }
  const parseGroups = (part: string): number[] | undefined => {
    if (part === "") return []
    const groups: number[] = []
    for (const group of part.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(group)) return undefined
      groups.push(Number.parseInt(group, 16))
    }
    return groups
  }
  const halves = text.split("::")
  if (halves.length > 2) return undefined
  if (halves.length === 2) {
    const left = parseGroups(halves[0] as string)
    const right = parseGroups(halves[1] as string)
    if (left === undefined || right === undefined) return undefined
    const total = left.length + right.length + suffix.length
    if (total > 8) return undefined
    return [...left, ...Array<number>(8 - total).fill(0), ...right, ...suffix]
  }
  const parsed = parseGroups(text)
  if (parsed === undefined) return undefined
  const groups = [...parsed, ...suffix]
  return groups.length === 8 ? groups : undefined
}

function isPublicIpv6(groups: readonly number[]): boolean {
  // IPv4-mapped ::ffff:a.b.c.d inherits the embedded IPv4 classification.
  if (groups[0] === 0 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0xffff) {
    const high = groups[6] as number
    const low = groups[7] as number
    return isPublicIpv4(`${String(high >> 8)}.${String(high & 0xff)}.${String(low >> 8)}.${String(low & 0xff)}`)
  }
  // Only global unicast 2000::/3 is eligible; this rejects ::, ::1, ULA, link-local, site-local, multicast and discard space.
  if (((groups[0] as number) & 0xe000) !== 0x2000) return false
  if (groups[0] === 0x2001 && (groups[1] as number) <= 0x01ff) return false
  if (groups[0] === 0x2001 && groups[1] === 0x0db8) return false
  if (groups[0] === 0x2002) return false
  if (groups[0] === 0x3fff) return false
  return true
}

/** True only for globally routable unicast IPv4/IPv6 addresses. */
export function isPublicWebhookAddress(address: string): boolean {
  const raw = normalizeWebhookHostname(address)
  const family = isIP(raw)
  if (family === 4) return isPublicIpv4(raw)
  if (family === 6) {
    const groups = parseIpv6(raw)
    return groups !== undefined && isPublicIpv6(groups)
  }
  return false
}

/** True for loopback hosts that may use plain http under the existing scheme rule. */
export function isLoopbackWebhookHost(raw: string): boolean {
  const host = normalizeWebhookHostname(raw)
  if (host === "localhost" || host.endsWith(".localhost")) return true
  const family = isIP(host)
  if (family === 4) return host.startsWith("127.")
  if (family === 6) {
    const groups = parseIpv6(host)
    return groups !== undefined && groups.slice(0, 7).every(group => group === 0) && groups[7] === 1
  }
  return false
}

function isInternalWebhookHostname(host: string): boolean {
  if (host === "localhost" || host === "local") return true
  if ([".localhost", ".local", ".internal", ".home.arpa", ".lan", ".localdomain", ".intranet", ".corp", ".private"].some(suffix => host.endsWith(suffix))) return true
  // Single-label names are resolved through local search domains rather than the public DNS tree.
  return !host.includes(".")
}

/** Static registration-time policy: allowlisted hosts pass; others must be public IPs or public-looking DNS names. */
export function isWebhookHostnameAllowed(rawHost: string, allowedHosts: ReadonlySet<string>): boolean {
  const host = normalizeWebhookHostname(rawHost)
  if (host === "") return false
  if (allowedHosts.has(host)) return true
  const family = isIP(host)
  if (family === 4 || family === 6) return isPublicWebhookAddress(host)
  return !isInternalWebhookHostname(host)
}

/** Default production resolver for dispatch-time checks. */
export const defaultWebhookHostResolver: WebhookHostResolver = async (hostname) => {
  const rows = await lookup(hostname, { all: true, verbatim: true })
  return rows.map(row => row.address)
}

/**
 * Resolve the target host and reject any non-public address unless the hostname is allowlisted.
 * Returns undefined when the outbound attempt may proceed.
 */
export async function webhookTargetError(url: string, options: {
  readonly allowedHosts: ReadonlySet<string>
  readonly resolveHost: WebhookHostResolver
}): Promise<"webhook_target_forbidden" | "webhook_target_unresolved" | undefined> {
  let hostname: string
  try { hostname = new URL(url).hostname } catch { return "webhook_target_forbidden" }
  const host = normalizeWebhookHostname(hostname)
  if (host === "") return "webhook_target_forbidden"
  if (options.allowedHosts.has(host)) return undefined
  const family = isIP(host)
  if (family === 4 || family === 6) return isPublicWebhookAddress(host) ? undefined : "webhook_target_forbidden"
  if (isInternalWebhookHostname(host)) return "webhook_target_forbidden"
  let addresses: readonly string[]
  try { addresses = await options.resolveHost(host) } catch { return "webhook_target_unresolved" }
  if (addresses.length === 0) return "webhook_target_unresolved"
  if (addresses.some(address => !isPublicWebhookAddress(address))) return "webhook_target_forbidden"
  return undefined
}
