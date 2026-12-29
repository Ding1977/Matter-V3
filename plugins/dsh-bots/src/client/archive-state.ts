/**
 * Session-scoped record of Bots archived from the ⋯ menu in this tab.
 *
 * The snapshot refresh is authoritative; this short-lived overlay only hides
 * a just-archived row immediately, before the next snapshot arrives, so the
 * row disappears on click. Cleared on reload; never persisted.
 */
const archived = new Set<string>()

/** Ids archived in this page session. */
export function archivedBotIds(): ReadonlySet<string> {
  return archived
}

/** Remember one archived Bot id (no-op when already present). */
export function markBotArchived(botId: string): void {
  archived.add(botId)
  // Bound the overlay; a long session re-syncs from the snapshot anyway.
  if (archived.size > 100) {
    const first = archived.values().next().value
    if (first !== undefined) archived.delete(first)
  }
}

/** Clear the overlay (tests / reset). */
export function clearArchivedBots(): void {
  archived.clear()
}
