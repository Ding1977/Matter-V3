/**
 * Membership snapshot: the in-memory answer to "what is this principal's role".
 *
 * The note (D4) requires two properties that pull in opposite directions:
 *
 * - **Fast**: every gateway call and every list row asks the same question, so the
 *   answer cannot be a database read.
 * - **Immediately revocable**: a role change or a removed member must stop working
 *   on the next decision, not after a TTL.
 *
 * The compromise is a cache that is *authoritative while it lasts*: writes to
 * membership call {@link MembershipCache.invalidate}, and every invalidation bumps a
 * version. A decision reads `version()` and `role()` once; a caller that wants to
 * pin a consistent pair takes them together (see {@link MembershipCache.snapshot}).
 *
 * @module @matter/authorize/cache
 */

import type { MemberRole } from "@matter/vocab"

/** One principal's cached membership. */
export interface Membership {
  readonly principalId: string
  readonly role: MemberRole
  /** Workspace the role belongs to; a principal may hold different roles per workspace. */
  readonly workspaceId: string
}

/** A role plus the version it was read at. */
export interface MembershipSnapshot {
  readonly membership: Membership
  /** Bumped on every invalidation; a stale snapshot is detectable, not silently wrong. */
  readonly version: number
}

/** The cache surface used by controllers and the gateway. */
export interface MembershipCache {
  /**
   * Record or replace one principal's role.
   * @param membership - principal, workspace and role.
   */
  set(membership: Membership): void
  /**
   * Read one principal's membership.
   * @param principalId - principal id.
   * @param workspaceId - workspace the caller is acting in.
   * @returns the membership, or `undefined` when the principal is not a member here.
   */
  get(principalId: string, workspaceId: string): Membership | undefined
  /**
   * Read a membership together with the version it was read at.
   * @param principalId - principal id.
   * @param workspaceId - workspace the caller is acting in.
   * @returns the snapshot, or `undefined`.
   */
  snapshot(principalId: string, workspaceId: string): MembershipSnapshot | undefined
  /**
   * Drop one principal's membership. The next lookup must miss.
   * @param principalId - principal id.
   */
  invalidate(principalId: string): void
  /** Drop every membership (workspace reset, policy reload). */
  clear(): void
  /** Current version; monotonic, bumped by every invalidation. */
  version(): number
  /** Number of cached principals, for tests and diagnostics. */
  size(): number
}

/**
 * Create an empty membership cache.
 * @returns a fresh cache.
 */
export function createMembershipCache(): MembershipCache {
  const entries = new Map<string, Membership>()
  let version = 0

  /** Cache key: a principal can hold one role per workspace. */
  const keyOf = (principalId: string, workspaceId: string): string => `${principalId}\u0000${workspaceId}`

  return {
    set(membership) {
      entries.set(keyOf(membership.principalId, membership.workspaceId), membership)
      version += 1
    },
    get(principalId, workspaceId) {
      return entries.get(keyOf(principalId, workspaceId))
    },
    snapshot(principalId, workspaceId) {
      const membership = entries.get(keyOf(principalId, workspaceId))
      return membership === undefined ? undefined : { membership, version }
    },
    invalidate(principalId) {
      let dropped = false
      for (const [key, membership] of entries) {
        if (membership.principalId !== principalId) continue
        entries.delete(key)
        dropped = true
      }
      // Nothing cached ⇒ nothing to revoke: the next lookup already misses.
      // A real drop bumps the version so holders of the old snapshot can notice.
      if (dropped) version += 1
    },
    clear() {
      entries.clear()
      version += 1
    },
    version() {
      return version
    },
    size() {
      return entries.size
    },
  }
}
