import { BROWSER_LIMITS, UNTRUSTED_PAGE_NOTICE } from './limits.ts'
import { BrowserError } from './errors.ts'

export interface SnapshotTruncation {
  readonly text: string
  readonly truncated: boolean
}

/** Truncate snapshot text at a code-unit-safe boundary and make the cut explicit. */
export function truncateSnapshotText(text: string, maxChars: number = BROWSER_LIMITS.snapshotChars): SnapshotTruncation {
  if (maxChars <= 0) throw new RangeError('maxChars must be positive')
  if (text.length <= maxChars) return { text, truncated: false }
  const notice = '\n… [snapshot truncated; request interactive/selector/depth to narrow]'
  const budget = Math.max(0, maxChars - notice.length)
  // Do not split a surrogate pair.
  let cut = budget
  if (cut > 0) {
    const code = text.charCodeAt(cut - 1)
    if (code >= 0xd800 && code <= 0xdbff) cut -= 1
  }
  return { text: text.slice(0, cut) + notice, truncated: true }
}

/** Format the model-facing snapshot payload with explicit untrusted-data labeling. */
export function renderSnapshotForModel(input: { pageId: string; revision: number | string; url: string; title: string; snapshot: string; truncated: boolean }): string {
  return JSON.stringify({
    notice: UNTRUSTED_PAGE_NOTICE,
    pageId: input.pageId,
    revision: input.revision,
    url: input.url,
    title: input.title,
    snapshot: input.snapshot,
    truncated: input.truncated,
  }, null, 2)
}

export interface ElementRef {
  readonly ref: string
  readonly revision: number
  readonly role?: string
  readonly name?: string
}

export function isElementRef(value: string): boolean {
  return /^@e\d+$/.test(value)
}

export function staleRefError(ref: string, expectedRevision: number, actualRevision: number): BrowserError {
  return new BrowserError('browser_stale_ref', 'The element reference is stale; take a new snapshot and retry.', { ref, expectedRevision, actualRevision })
}

export function assertRefCurrent(ref: string, refRevision: number, currentRevision: number): void {
  if (!isElementRef(ref)) throw new BrowserError('browser_element_not_interactable', 'The element reference is not valid.')
  if (refRevision !== currentRevision) throw staleRefError(ref, refRevision, currentRevision)
}
