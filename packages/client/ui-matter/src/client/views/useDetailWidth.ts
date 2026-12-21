/**
 * The detail column's width: a stored named tier (narrow / standard / wide),
 * the scroll area's measured room, and the geometry that fits one to the other.
 *
 * The tier lives in localStorage under `matter.detail.widthTier` and is shared
 * by the detail page and its display-settings control through a browser event,
 * so both stay in sync without a Session store. A legacy numeric width key is
 * read once and mapped onto the nearest tier. Storage that cannot be read or
 * written leaves the default in place.
 *
 * @module @matter/ui-matter/client/views/useDetailWidth
 */

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type CSSProperties } from "react"
import {
  DETAIL_WIDTH_DEFAULT_TIER,
  DETAIL_WIDTH_TIERS,
  DETAIL_WIDTH_TIER_PIXELS,
  detailWidthGeometry,
  detailWidthTierFromPixels,
  normalizeDetailWidthTier,
  type DetailWidthGeometry,
  type DetailWidthTier,
} from "../domain/index.ts"

/** localStorage key for the named detail width tier. */
export const DETAIL_WIDTH_STORAGE_KEY = "matter.detail.widthTier"
/** Legacy pixel preference key read only to map old preferences to a tier. */
export const DETAIL_WIDTH_LEGACY_KEY = "matter.detail.width"
/** Browser event name that notifies subscribers in the same page. */
const DETAIL_WIDTH_EVENT = "matter:detail-width"

/** Read the stored tier, falling back to a mapped legacy numeric preference. */
export function readDetailWidthTier(): DetailWidthTier {
  try {
    const raw = globalThis.localStorage?.getItem(DETAIL_WIDTH_STORAGE_KEY)
    if (raw !== null && raw !== undefined && raw !== "") return normalizeDetailWidthTier(raw)
    const legacy = globalThis.localStorage?.getItem(DETAIL_WIDTH_LEGACY_KEY)
    if (legacy !== null && legacy !== undefined && legacy !== "") return detailWidthTierFromPixels(Number(legacy))
  } catch {
    // Storage is blocked: the default tier applies this session.
  }
  return DETAIL_WIDTH_DEFAULT_TIER
}

/** Persist the tier and notify same-page subscribers. */
export function writeDetailWidthTier(tier: DetailWidthTier): void {
  try {
    globalThis.localStorage?.setItem(DETAIL_WIDTH_STORAGE_KEY, tier)
    globalThis.localStorage?.removeItem(DETAIL_WIDTH_LEGACY_KEY)
  } catch {
    // Storage is blocked: the tier still applies for this session through the event.
  }
  try {
    globalThis.dispatchEvent(new Event(DETAIL_WIDTH_EVENT))
  } catch {
    // No window (tests / SSR): the in-memory React state still updates.
  }
}

function subscribeDetailWidth(onChange: () => void): () => void {
  if (typeof globalThis.addEventListener !== "function") return () => undefined
  globalThis.addEventListener(DETAIL_WIDTH_EVENT, onChange)
  return () => { globalThis.removeEventListener(DETAIL_WIDTH_EVENT, onChange) }
}

/** What the detail view needs to draw its column and change the tier. */
export interface DetailWidth {
  /** Ref for the scroll area whose content width is the column's room. */
  readonly scrollRef: (element: HTMLDivElement | null) => void
  /** Inline style for the column: its resolved width. */
  readonly columnStyle: CSSProperties
  /** Resize bounds and the width drawn. */
  readonly geometry: DetailWidthGeometry
  /** Active named width tier. */
  readonly tier: DetailWidthTier
  /** The tiers offered in display settings. */
  readonly tiers: readonly DetailWidthTier[]
  /** Set the tier preference. */
  readonly setTier: (tier: DetailWidthTier) => void
  /** Legacy pixel setter mapped onto the nearest tier. */
  readonly setWidth: (width: number) => void
}

/**
 * Resolve the detail column's width from the stored tier and the room the
 * scroll area reports.
 * @returns the scroll ref, the column style, the tier controls and the setter.
 */
export function useDetailWidth(): DetailWidth {
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null)
  const [available, setAvailable] = useState<number | undefined>(undefined)
  const tier = useSyncExternalStore(subscribeDetailWidth, readDetailWidthTier, () => DETAIL_WIDTH_DEFAULT_TIER)

  useEffect(() => {
    if (scrollElement === null || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1]
      const width = entry?.contentBoxSize?.[0]?.inlineSize ?? entry?.contentRect.width
      if (width !== undefined) setAvailable(width)
    })
    observer.observe(scrollElement)
    return () => { observer.disconnect() }
  }, [scrollElement])

  const geometry = detailWidthGeometry(available, DETAIL_WIDTH_TIER_PIXELS[tier])
  const columnStyle = useMemo<CSSProperties>(() => ({ width: `${geometry.width}px` }), [geometry.width])
  const setTier = useCallback((next: DetailWidthTier) => {
    writeDetailWidthTier(normalizeDetailWidthTier(next))
  }, [])
  const setWidth = useCallback((width: number) => {
    writeDetailWidthTier(detailWidthTierFromPixels(width))
  }, [])
  return {
    scrollRef: setScrollElement,
    columnStyle,
    geometry,
    tier,
    tiers: DETAIL_WIDTH_TIERS,
    setTier,
    setWidth,
  }
}
