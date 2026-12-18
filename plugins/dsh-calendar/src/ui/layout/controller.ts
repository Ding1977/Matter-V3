import { useCallback, useEffect, useId, useMemo, useState } from "react"

/** Initial geometry and bounds for one resizable column. */
export interface ColumnOptions {
  readonly defaultOpen?: boolean
  readonly defaultWidth?: number
  readonly minWidth?: number
  readonly maxWidth?: number
}

/** Right rail also owns the active tab and the two-pane split state. */
export interface RightRailOptions extends ColumnOptions {
  readonly defaultTab?: string | null
}

/** Options accepted by {@link useThreeColumnLayout}. */
export interface ThreeColumnLayoutOptions {
  readonly left?: ColumnOptions
  readonly right?: RightRailOptions
  /** Main width kept free before the right rail switches to overlay. */
  readonly minMainWidth?: number
  /** Frame width below which sidebars collapse by default and act as drawers. */
  readonly sidebarAutoCollapseWidth?: number
  /** Optional JSON state slot in localStorage for this page instance. */
  readonly storageKey?: string
}

/** Shared controller for the left sidebar or the right rail column. */
export interface PanelController {
  readonly open: boolean
  readonly width: number
  readonly minWidth: number
  readonly maxWidth: number
  /** Stable region id used by aria-controls. */
  readonly panelId: string
  readonly toggle: () => void
  readonly openPanel: () => void
  readonly close: () => void
  readonly setWidth: (px: number) => void
}

/** Right rail controller with tab selection and an optional two-pane split. */
export interface RightRailController extends PanelController {
  readonly activeTabId: string | null
  readonly secondaryActiveTabId: string | null
  readonly split: boolean
  readonly splitRatio: number
  readonly fullscreen: boolean
  readonly openTab: (tabId?: string) => void
  readonly setActiveTab: (tabId: string | null) => void
  readonly setSecondaryActiveTab: (tabId: string | null) => void
  readonly setSplit: (split: boolean) => void
  readonly setSplitRatio: (ratio: number) => void
  readonly setFullscreen: (fullscreen: boolean) => void
  readonly toggleFullscreen: () => void
}

/** Controller returned by {@link useThreeColumnLayout}. */
export interface ThreeColumnLayoutController {
  readonly left: PanelController
  readonly right: RightRailController
  readonly minMainWidth: number
  readonly sidebarAutoCollapseWidth: number
  readonly storageKey?: string
}

const LEFT_DEFAULT_WIDTH = 240
const LEFT_MIN_WIDTH = 192
const LEFT_MAX_WIDTH = 360
const RIGHT_DEFAULT_WIDTH = 340
const RIGHT_MIN_WIDTH = 280
const RIGHT_MAX_WIDTH = 560
const DEFAULT_MIN_MAIN_WIDTH = 400
const DEFAULT_AUTO_COLLAPSE_WIDTH = 768
const MIN_SPLIT_RATIO = 0.2
const MAX_SPLIT_RATIO = 0.8
/** Width a rail grows to when split, so both panes keep their tab strip legible. */
const SPLIT_RAIL_MIN_WIDTH = 500

/** Clamp a width into its configured range, rounding to whole pixels. */
export function clampWidth(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return Math.round(min)
  return Math.min(max, Math.max(min, Math.round(value)))
}

/** Clamp the split ratio so neither pane disappears. */
export function clampSplitRatio(value: number): number {
  if (!Number.isFinite(value)) return 0.5
  return Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, value))
}

interface StoredLayout {
  readonly leftOpen?: unknown
  readonly leftWidth?: unknown
  readonly rightOpen?: unknown
  readonly rightWidth?: unknown
  readonly activeTabId?: unknown
  readonly secondaryTabId?: unknown
  readonly split?: unknown
  readonly splitRatio?: unknown
  readonly splitRestoreWidth?: unknown
  readonly fullscreen?: unknown
}

function readStored(key: string | undefined): StoredLayout {
  if (key === undefined || typeof window === "undefined") return {}
  try {
    const raw = window.localStorage.getItem(key)
    if (raw === null) return {}
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === "object" && parsed !== null ? parsed as StoredLayout : {}
  } catch {
    return {}
  }
}

function storedTab(value: unknown): string | null | undefined {
  if (typeof value === "string") return value
  if (value === null) return null
  return undefined
}

interface LayoutState {
  readonly leftOpen: boolean
  readonly leftWidth: number
  readonly rightOpen: boolean
  readonly rightWidth: number
  readonly activeTabId: string | null
  readonly secondaryTabId: string | null
  readonly split: boolean
  readonly splitRatio: number
  /** Width saved while split grew the rail, restored when the split closes. */
  readonly splitRestoreWidth: number | null
  readonly fullscreen: boolean
}

/**
 * State for one three-column page instance. Nothing is global: two pages
 * mounted side by side keep independent open, width, tab and split state.
 * Widths and open flags are restored from `storageKey` when supplied.
 */
export function useThreeColumnLayout(options: ThreeColumnLayoutOptions = {}): ThreeColumnLayoutController {
  const leftDefaultOpen = options.left?.defaultOpen ?? false
  const leftDefaultWidth = options.left?.defaultWidth ?? LEFT_DEFAULT_WIDTH
  const leftMinWidth = options.left?.minWidth ?? LEFT_MIN_WIDTH
  const leftMaxWidth = options.left?.maxWidth ?? LEFT_MAX_WIDTH
  const rightDefaultOpen = options.right?.defaultOpen ?? false
  const rightDefaultWidth = options.right?.defaultWidth ?? RIGHT_DEFAULT_WIDTH
  const rightMinWidth = options.right?.minWidth ?? RIGHT_MIN_WIDTH
  const rightMaxWidth = options.right?.maxWidth ?? RIGHT_MAX_WIDTH
  const minMainWidth = options.minMainWidth ?? DEFAULT_MIN_MAIN_WIDTH
  const sidebarAutoCollapseWidth = options.sidebarAutoCollapseWidth ?? DEFAULT_AUTO_COLLAPSE_WIDTH
  const leftId = `${useId()}-left`
  const rightId = `${useId()}-right`

  const [state, setState] = useState<LayoutState>(() => {
    const stored = readStored(options.storageKey)
    const leftOpen = typeof stored.leftOpen === "boolean" ? stored.leftOpen : leftDefaultOpen
    const leftWidth = typeof stored.leftWidth === "number" ? clampWidth(stored.leftWidth, leftMinWidth, leftMaxWidth) : clampWidth(leftDefaultWidth, leftMinWidth, leftMaxWidth)
    const rightOpen = typeof stored.rightOpen === "boolean" ? stored.rightOpen : rightDefaultOpen
    const rightWidth = typeof stored.rightWidth === "number" ? clampWidth(stored.rightWidth, rightMinWidth, rightMaxWidth) : clampWidth(rightDefaultWidth, rightMinWidth, rightMaxWidth)
    const activeTabId = storedTab(stored.activeTabId) ?? options.right?.defaultTab ?? null
    const secondaryTabId = storedTab(stored.secondaryTabId) ?? null
    const split = typeof stored.split === "boolean" ? stored.split : false
    const splitRatio = typeof stored.splitRatio === "number" ? clampSplitRatio(stored.splitRatio) : 0.5
    const splitRestoreWidth = typeof stored.splitRestoreWidth === "number"
      ? clampWidth(stored.splitRestoreWidth, rightMinWidth, rightMaxWidth)
      : null
    const fullscreen = typeof stored.fullscreen === "boolean" ? stored.fullscreen : false
    return { leftOpen, leftWidth, rightOpen, rightWidth, activeTabId, secondaryTabId, split, splitRatio, splitRestoreWidth, fullscreen }
  })

  useEffect(() => {
    if (options.storageKey === undefined || typeof window === "undefined") return
    try {
      window.localStorage.setItem(options.storageKey, JSON.stringify(state))
    } catch {
      // Storage may be unavailable or full; the mounted layout stays usable.
    }
  }, [options.storageKey, state])

  const leftToggle = useCallback(() => {
    setState(current => ({ ...current, leftOpen: !current.leftOpen }))
  }, [])
  const leftOpenPanel = useCallback(() => {
    setState(current => current.leftOpen ? current : { ...current, leftOpen: true })
  }, [])
  const leftClose = useCallback(() => {
    setState(current => current.leftOpen ? { ...current, leftOpen: false } : current)
  }, [])
  const leftSetWidth = useCallback((px: number) => {
    const width = clampWidth(px, leftMinWidth, leftMaxWidth)
    setState(current => current.leftWidth === width ? current : { ...current, leftWidth: width })
  }, [leftMinWidth, leftMaxWidth])

  const rightToggle = useCallback(() => {
    setState(current => {
      if (current.rightOpen) return current.fullscreen ? { ...current, rightOpen: false, fullscreen: false } : { ...current, rightOpen: false }
      return { ...current, rightOpen: true }
    })
  }, [])
  const rightOpenPanel = useCallback(() => {
    setState(current => current.rightOpen ? current : { ...current, rightOpen: true })
  }, [])
  const rightClose = useCallback(() => {
    setState(current => current.rightOpen || current.fullscreen ? { ...current, rightOpen: false, fullscreen: false } : current)
  }, [])
  const rightSetWidth = useCallback((px: number) => {
    const width = clampWidth(px, rightMinWidth, rightMaxWidth)
    setState(current => (current.rightWidth === width && current.splitRestoreWidth === null
      ? current
      : { ...current, rightWidth: width, splitRestoreWidth: null }))
  }, [rightMinWidth, rightMaxWidth])
  const openTab = useCallback((tabId?: string) => {
    setState(current => (
      current.rightOpen && (tabId === undefined || current.activeTabId === tabId)
        ? current
        : { ...current, rightOpen: true, ...(tabId === undefined ? {} : { activeTabId: tabId }) }
    ))
  }, [])
  const setActiveTab = useCallback((tabId: string | null) => {
    setState(current => current.activeTabId === tabId ? current : { ...current, activeTabId: tabId })
  }, [])
  const setSecondaryActiveTab = useCallback((tabId: string | null) => {
    setState(current => current.secondaryTabId === tabId ? current : { ...current, secondaryTabId: tabId })
  }, [])
  const setSplit = useCallback((split: boolean) => {
    setState(current => {
      if (current.split === split) return current
      if (split) {
        const target = Math.min(rightMaxWidth, Math.max(rightMinWidth, SPLIT_RAIL_MIN_WIDTH))
        if (current.rightWidth < target) {
          return { ...current, split: true, rightWidth: target, splitRestoreWidth: current.rightWidth }
        }
        return { ...current, split: true, splitRestoreWidth: null }
      }
      const restored = current.splitRestoreWidth === null
        ? current.rightWidth
        : clampWidth(current.splitRestoreWidth, rightMinWidth, rightMaxWidth)
      return { ...current, split: false, splitRestoreWidth: null, rightWidth: restored }
    })
  }, [rightMinWidth, rightMaxWidth])
  const setSplitRatio = useCallback((ratio: number) => {
    const next = clampSplitRatio(ratio)
    setState(current => current.splitRatio === next ? current : { ...current, splitRatio: next })
  }, [])
  const setFullscreen = useCallback((fullscreen: boolean) => {
    setState(current => {
      if (current.fullscreen === fullscreen && (!fullscreen || current.rightOpen)) return current
      return { ...current, rightOpen: fullscreen ? true : current.rightOpen, fullscreen }
    })
  }, [])
  const toggleFullscreen = useCallback(() => {
    setState(current => ({ ...current, rightOpen: true, fullscreen: !current.fullscreen }))
  }, [])

  const left = useMemo<PanelController>(() => ({
    open: state.leftOpen,
    width: state.leftWidth,
    minWidth: leftMinWidth,
    maxWidth: leftMaxWidth,
    panelId: leftId,
    toggle: leftToggle,
    openPanel: leftOpenPanel,
    close: leftClose,
    setWidth: leftSetWidth,
  }), [state.leftOpen, state.leftWidth, leftMinWidth, leftMaxWidth, leftId, leftToggle, leftOpenPanel, leftClose, leftSetWidth])

  const right = useMemo<RightRailController>(() => ({
    open: state.rightOpen,
    width: state.rightWidth,
    minWidth: rightMinWidth,
    maxWidth: rightMaxWidth,
    panelId: rightId,
    activeTabId: state.activeTabId,
    secondaryActiveTabId: state.secondaryTabId,
    split: state.split,
    splitRatio: state.splitRatio,
    fullscreen: state.fullscreen,
    toggle: rightToggle,
    openPanel: rightOpenPanel,
    close: rightClose,
    setWidth: rightSetWidth,
    openTab,
    setActiveTab,
    setSecondaryActiveTab,
    setSplit,
    setSplitRatio,
    setFullscreen,
    toggleFullscreen,
  }), [
    state.rightOpen, state.rightWidth, state.activeTabId, state.secondaryTabId, state.split, state.splitRatio, state.fullscreen,
    rightMinWidth, rightMaxWidth, rightId, rightToggle, rightOpenPanel, rightClose, rightSetWidth,
    openTab, setActiveTab, setSecondaryActiveTab, setSplit, setSplitRatio, setFullscreen, toggleFullscreen,
  ])

  return useMemo<ThreeColumnLayoutController>(() => ({
    left,
    right,
    minMainWidth,
    sidebarAutoCollapseWidth,
    ...(options.storageKey === undefined ? {} : { storageKey: options.storageKey }),
  }), [left, right, minMainWidth, sidebarAutoCollapseWidth, options.storageKey])
}
