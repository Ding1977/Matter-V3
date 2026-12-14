/**
 * Presence: who is online, what they are looking at, and which block they are
 * editing right now — held in memory, never written down.
 *
 * ## Why this package has no storage dependency
 *
 * The note is explicit: presence must not appear in `activity` and must not be
 * persisted. The cheapest way to keep that true is to not import the storage
 * package at all, and `verify-matter-presence-memory` fails the build if the
 * import appears. A restart losing presence is correct: it is a hint, not a fact.
 *
 * ## Expiry is the reader's job
 *
 * A dead tab never sends `leave`, so every read takes `now` and ignores entries
 * older than {@link PRESENCE_TTL_MS}. `sweep` exists to reclaim memory, not to
 * make reads correct — a reader that forgets to pass `now` would still see ghosts.
 *
 * @module @matter/presence
 */

/** How long an entry stays valid without a heartbeat. */
export const PRESENCE_TTL_MS = 60_000

/** One live presence record. */
export interface PresenceEntry {
  /** Owning workspace. */
  readonly workspaceId: string
  /** Member the presence belongs to. */
  readonly memberId: string
  /** Entity family being viewed. */
  readonly entityKind: string
  /** Entity id being viewed. */
  readonly entityId: string
  /** Block being edited, when the member is editing one. */
  readonly blockId: string | undefined
  /** Last heartbeat instant. */
  readonly at: number
}

/** Presence operations over an in-memory map. */
export interface PresenceStore {
  /**
   * Record that a member is looking at (and maybe editing) one entity.
   * A second `enter` replaces the previous position: one member is in one place.
   * @param input - workspace, member, entity, optional block and instant.
   */
  enter(input: {
    readonly workspaceId: string
    readonly memberId: string
    readonly entityKind: string
    readonly entityId: string
    readonly blockId?: string
    readonly at: number
  }): void
  /**
   * Drop a member's presence.
   * @param input - workspace and member.
   * @returns whether a record was removed.
   */
  leave(input: { readonly workspaceId: string; readonly memberId: string }): boolean
  /**
   * Refresh a member's heartbeat.
   * @param input - workspace, member and instant.
   * @returns false when the member has no live record.
   */
  heartbeat(input: { readonly workspaceId: string; readonly memberId: string; readonly at: number }): boolean
  /**
   * List who is currently viewing one entity.
   * @param input - entity and read instant.
   * @returns non-expired entries.
   */
  viewers(input: {
    readonly entityKind: string
    readonly entityId: string
    readonly now: number
  }): readonly PresenceEntry[]
  /**
   * Who is editing one block right now.
   *
   * `exceptMemberId` lets a caller ask "is someone else editing this", which is
   * the question the lock hint answers.
   * @param input - entity, block, read instant and optional self exclusion.
   * @returns the first other editor, or `undefined`.
   */
  blockLock(input: {
    readonly entityKind: string
    readonly entityId: string
    readonly blockId: string
    readonly now: number
    readonly exceptMemberId?: string
  }): PresenceEntry | undefined
  /**
   * Remove expired entries.
   * @param now - read instant.
   * @returns how many entries were removed.
   */
  sweep(now: number): number
  /** Number of records held, expired included. */
  size(): number
}

/**
 * Create an empty in-memory presence store.
 * @returns the store.
 */
export function createPresenceStore(): PresenceStore {
  const entries = new Map<string, PresenceEntry>()

  /** One member is in one place, so workspace + member is the whole key. */
  const keyOf = (workspaceId: string, memberId: string): string => `${workspaceId}\u0000${memberId}`

  /** Whether an entry is still fresh at `now`. */
  const isFresh = (entry: PresenceEntry, now: number): boolean => now - entry.at <= PRESENCE_TTL_MS

  return {
    enter: (input) => {
      entries.set(keyOf(input.workspaceId, input.memberId), {
        workspaceId: input.workspaceId,
        memberId: input.memberId,
        entityKind: input.entityKind,
        entityId: input.entityId,
        blockId: input.blockId,
        at: input.at,
      })
    },
    leave: ({ workspaceId, memberId }) => entries.delete(keyOf(workspaceId, memberId)),
    heartbeat: ({ workspaceId, memberId, at }) => {
      const key = keyOf(workspaceId, memberId)
      const current = entries.get(key)
      if (current === undefined) return false
      entries.set(key, { ...current, at })
      return true
    },
    viewers: ({ entityKind, entityId, now }) => [...entries.values()]
      .filter((entry) => entry.entityKind === entityKind && entry.entityId === entityId && isFresh(entry, now)),
    blockLock: ({ entityKind, entityId, blockId, now, exceptMemberId }) => [...entries.values()]
      .find((entry) => entry.entityKind === entityKind
        && entry.entityId === entityId
        && entry.blockId === blockId
        && isFresh(entry, now)
        && entry.memberId !== exceptMemberId),
    sweep: (now) => {
      let removed = 0
      for (const [key, entry] of entries) {
        if (isFresh(entry, now)) continue
        entries.delete(key)
        removed += 1
      }
      return removed
    },
    size: () => entries.size,
  }
}
