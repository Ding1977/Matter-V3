import type { BrowserAnnotation } from '../../shared/annotations.ts'
import { BROWSER_LIMITS } from '../../shared/limits.ts'

export type AnnotationFilter = 'all' | 'unsent' | 'delivered'

/** Newest annotations first; delivered and stale records stay visible for history. */
export function sortAnnotations(annotations: readonly BrowserAnnotation[]): BrowserAnnotation[] {
  return [...annotations].sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
}

export function upsertAnnotation(annotations: readonly BrowserAnnotation[], next: BrowserAnnotation): BrowserAnnotation[] {
  const index = annotations.findIndex(item => item.id === next.id)
  if (index < 0) return sortAnnotations([...annotations, next])
  const copy = [...annotations]
  copy[index] = next
  return sortAnnotations(copy)
}

export function removeAnnotationFromList(annotations: readonly BrowserAnnotation[], id: string): BrowserAnnotation[] {
  return annotations.filter(item => item.id !== id)
}

export function filterAnnotations(annotations: readonly BrowserAnnotation[], filter: AnnotationFilter, pageId?: string): BrowserAnnotation[] {
  return sortAnnotations(annotations).filter(item => {
    if (pageId !== undefined && item.pageId !== pageId) return false
    if (filter === 'unsent') return item.deliveredAt === null
    if (filter === 'delivered') return item.deliveredAt !== null
    return true
  })
}

export function canSubmitAnnotationNote(note: string): boolean {
  const trimmed = note.trim()
  return trimmed.length > 0 && trimmed.length <= BROWSER_LIMITS.noteChars
}

export function annotationStatusKey(annotation: BrowserAnnotation): 'delivered' | 'unsent' | 'stale' {
  if (annotation.deliveredAt !== null) return 'delivered'
  if (annotation.state !== 'live') return 'stale'
  return 'unsent'
}

export function annotationAnchorSummary(annotation: BrowserAnnotation): string {
  if (annotation.anchor === null) return ''
  const { role, name, selector } = annotation.anchor
  return [role, name, selector].filter(part => part.length > 0).join(' · ')
}

export type AnnotationDrawingTool = 'rect' | 'arrow' | 'pen'

export type AnnotationDrawing =
  | { readonly tool: 'rect'; readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly color: string }
  | { readonly tool: 'arrow'; readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number; readonly color: string }
  | { readonly tool: 'pen'; readonly points: readonly { readonly x: number; readonly y: number }[]; readonly color: string }

export interface AnnotationStorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

const INCLUDE_DETAILS_KEY = 'dsh-browser:annotation:include-page-details'

export function loadAnnotationIncludeDetails(storage: AnnotationStorageLike | undefined): boolean {
  if (storage === undefined) return true
  try { return storage.getItem(INCLUDE_DETAILS_KEY) !== 'false' } catch { return true }
}

export function saveAnnotationIncludeDetails(storage: AnnotationStorageLike | undefined, value: boolean): void {
  if (storage === undefined) return
  try { storage.setItem(INCLUDE_DETAILS_KEY, value ? 'true' : 'false') } catch { /* storage may be unavailable */ }
}

export function annotationDraftStorageKey(sessionId: string, pageUrl: string): string {
  return `dsh-browser:annotation:draft:${encodeURIComponent(sessionId)}:${encodeURIComponent(pageUrl)}`
}

export function loadAnnotationDraft(storage: AnnotationStorageLike | undefined, key: string): string {
  if (storage === undefined || key.length === 0) return ''
  try { return storage.getItem(key) ?? '' } catch { return '' }
}

export function saveAnnotationDraft(storage: AnnotationStorageLike | undefined, key: string, value: string): void {
  if (storage === undefined || key.length === 0) return
  try {
    if (value.length === 0) storage.removeItem(key)
    else storage.setItem(key, value)
  } catch { /* storage may be unavailable */ }
}

/** Count user-drawn shapes attached as annotation style evidence. */
export function annotationDrawingCount(styleEvidence: unknown): number {
  if (typeof styleEvidence !== 'object' || styleEvidence === null || !('drawings' in styleEvidence)) return 0
  const drawings = (styleEvidence as { drawings?: unknown }).drawings
  return Array.isArray(drawings) ? drawings.length : 0
}
