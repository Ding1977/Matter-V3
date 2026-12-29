import type { BrowserGrant, BrowserGrantLevel } from '../shared/contracts.ts'
import { BrowserError } from '../shared/errors.ts'

/**
 * In-process session × page grants. Nothing here survives a DSH Host restart,
 * and only user UI RPC or an allowed-once approval can create a grant.
 */
export class GrantStore {
  private readonly grants = new Map<string, BrowserGrant>()
  private readonly openAllowed = new Set<string>()
  private readonly now: () => number

  constructor(now: () => number = Date.now) {
    this.now = now
  }

  private key(sessionId: string, pageId: string): string {
    return `${sessionId}\u0000${pageId}`
  }

  list(sessionId: string): BrowserGrant[] {
    const out: BrowserGrant[] = []
    for (const grant of this.grants.values()) {
      if (grant.sessionId === sessionId) out.push(grant)
    }
    return out.sort((a, b) => a.createdAt - b.createdAt || a.pageId.localeCompare(b.pageId))
  }

  get(sessionId: string, pageId: string): BrowserGrant | undefined {
    return this.grants.get(this.key(sessionId, pageId))
  }

  set(sessionId: string, pageId: string, level: BrowserGrantLevel, origin: string): BrowserGrant {
    const existing = this.get(sessionId, pageId)
    const grant: BrowserGrant = {
      sessionId,
      pageId,
      level,
      origin,
      createdAt: existing?.createdAt ?? this.now(),
    }
    this.grants.set(this.key(sessionId, pageId), grant)
    return grant
  }

  revoke(sessionId: string, pageId: string): boolean {
    return this.grants.delete(this.key(sessionId, pageId))
  }

  revokeSession(sessionId: string): number {
    let removed = 0
    for (const [key, grant] of this.grants) {
      if (grant.sessionId === sessionId) {
        this.grants.delete(key)
        removed += 1
      }
    }
    this.openAllowed.delete(sessionId)
    return removed
  }

  revokePage(pageId: string): number {
    let removed = 0
    for (const [key, grant] of this.grants) {
      if (grant.pageId === pageId) {
        this.grants.delete(key)
        removed += 1
      }
    }
    return removed
  }

  clear(): void {
    this.grants.clear()
    this.openAllowed.clear()
  }

  assertKnownLevel(level: unknown): asserts level is BrowserGrantLevel {
    if (level !== 'observe' && level !== 'interact') {
      throw new BrowserError('browser_invalid_request', 'The grant level must be observe or interact.')
    }
  }

  isOpenAllowed(sessionId: string): boolean {
    return this.openAllowed.has(sessionId)
  }

  allowOpen(sessionId: string): void {
    this.openAllowed.add(sessionId)
  }
}
