export interface HistoryEntryView {
  readonly profileId?: string
  readonly scope?: string
  readonly url: string
  readonly title: string
  readonly visitedAt: number
}

/** Case-insensitive search over title and URL; empty query returns the input order. */
export function filterHistory(entries: readonly HistoryEntryView[], query: string): HistoryEntryView[] {
  const needle = query.trim().toLowerCase()
  if (needle.length === 0) return [...entries]
  return entries.filter(entry => entry.title.toLowerCase().includes(needle) || entry.url.toLowerCase().includes(needle))
}

export function historyHost(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}

export function historySummary(entries: readonly HistoryEntryView[]): { total: number; hosts: string[]; latestAt: number | null } {
  const hosts = new Set<string>()
  let latestAt: number | null = null
  for (const entry of entries) {
    const host = historyHost(entry.url)
    if (host.length > 0) hosts.add(host)
    if (latestAt === null || entry.visitedAt > latestAt) latestAt = entry.visitedAt
  }
  return { total: entries.length, hosts: [...hosts].sort(), latestAt }
}

/** Merge duplicate URLs keeping the newest visit first (used by the history dialog). */
export function dedupeHistory(entries: readonly HistoryEntryView[]): HistoryEntryView[] {
  const seen = new Set<string>()
  const out: HistoryEntryView[] = []
  for (const entry of [...entries].sort((a, b) => b.visitedAt - a.visitedAt)) {
    if (seen.has(entry.url)) continue
    seen.add(entry.url)
    out.push(entry)
  }
  return out
}
