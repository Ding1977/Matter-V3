import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react"
import type { StoredLayoutState } from "../../domain/layoutStore"

export type { StoredLayoutState }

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
  /** Width the rail grows to when split; must sit inside the column bounds. */
  readonly splitMinWidth?: number
}

/** Host-provided layout persistence. `initial` undefined means the load is still in flight. */
export interface LayoutPersistence {
  readonly initial?: StoredLayoutState | null
  readonly save?: (state: StoredLayoutState) => void
}

/** Options accepted by {@link useThreeColumnLayout}. */
export interface ThreeColumnLayoutOptions {
  readonly left?: ColumnOptions
  readonly right?: RightRailOptions
  /** Main width kept free before the right rail switches to overlay. */
  readonly minMainWidth?: number
  /** Frame width below which sidebars collapse by default and act as drawers. */
  readonly sidebarAutoCollapseWidth?: number
  /** Optional Host persistence; the hook never touches browser storage itself. */
  readonly persisted?: LayoutPersistence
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

interface LayoutState extends StoredLayoutState {}

interface LayoutBounds {
  readonly leftMin: number
  readonly leftMax: number
  readonly rightMin: number
  readonly rightMax: number
}

function applyStored(source: StoredLayoutState | null | undefined, fallback: LayoutState, bounds: LayoutBounds): LayoutState {
  if (source === null || source === undefined) return fallback
  const tab = (value: unknown, fallbackValue: string | null): string | null =>
    value === null || typeof value === "string" ? value : fallbackValue
  return {
    leftOpen: typeof source.leftOpen === "boolean" ? source.leftOpen : fallback.leftOpen,
    leftWidth: typeof source.leftWidth === "number" ? clampWidth(source.leftWidth, bounds.leftMin, bounds.leftMax) : fallback.leftWidth,
    rightOpen: typeof source.rightOpen === "boolean" ? source.rightOpen : fallback.rightOpen,
    rightWidth: typeof source.rightWidth === "number" ? clampWidth(source.rightWidth, bounds.rightMin, bounds.rightMax) : fallback.rightWidth,
    activeTabId: tab(source.activeTabId, fallback.activeTabId),
    secondaryActiveTabId: tab(source.secondaryActiveTabId, fallback.secondaryActiveTabId),
    split: typeof source.split === "boolean" ? source.split : fallback.split,
    splitRatio: typeof source.splitRatio === "number" ? clampSplitRatio(source.splitRatio) : fallback.splitRatio,
    splitRestoreWidth: source.splitRestoreWidth === null ? null
      : typeof source.splitRestoreWidth === "number" ? clampWidth(source.splitRestoreWidth, bounds.rightMin, bounds.rightMax) : fallback.splitRestoreWidth,
    fullscreen: typeof source.fullscreen === "boolean" ? source.fullscreen : fallback.fullscreen,
  }
}

/**
 * State for one three-column page instance. Nothing is global: two pages
 * mounted side by side keep independent open, width, tab and split state.
 * Host persistence arrives through `persisted.initial` and `persisted.save`.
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
  const splitMinWidth = Math.max(rightMinWidth, Math.min(rightMaxWidth, options.right?.splitMinWidth ?? SPLIT_RAIL_MIN_WIDTH))
  const minMainWidth = options.minMainWidth ?? DEFAULT_MIN_MAIN_WIDTH
  const sidebarAutoCollapseWidth = options.sidebarAutoCollapseWidth ?? DEFAULT_AUTO_COLLAPSE_WIDTH
  const leftId = `${useId()}-left`
  const rightId = `${useId()}-right`
  const bounds: LayoutBounds = useMemo(() => ({
    leftMin: leftMinWidth, leftMax: leftMaxWidth, rightMin: rightMinWidth, rightMax: rightMaxWidth,
  }), [leftMinWidth, leftMaxWidth, rightMinWidth, rightMaxWidth])
  const defaults: LayoutState = useMemo(() => ({
    leftOpen: leftDefaultOpen,
    leftWidth: clampWidth(leftDefaultWidth, leftMinWidth, leftMaxWidth),
    rightOpen: rightDefaultOpen,
    rightWidth: clampWidth(rightDefaultWidth, rightMinWidth, rightMaxWidth),
    activeTabId: options.right?.defaultTab ?? null,
    secondaryActiveTabId: null,
    split: false,
    splitRatio: 0.5,
    splitRestoreWidth: null,
    fullscreen: false,
  }), [leftDefaultOpen, leftDefaultWidth, leftMinWidth, leftMaxWidth, rightDefaultOpen, rightDefaultWidth, rightMinWidth, rightMaxWidth, options.right?.defaultTab])

  const persisted = options.persisted
  const [state, setState] = useState<LayoutState>(() => applyStored(persisted?.initial, defaults, bounds))
  const [hydrated, setHydrated] = useState<boolean>(() => persisted === undefined || persisted.initial !== undefined)
  const dirty = useRef(false)
  const saveRef = useRef(persisted?.save)
  saveRef.current = persisted?.save

  // Apply a Host snapshot that arrives after mount only while the user has not
  // already interacted with the layout; an explicit `null` means "no saved state".
  useEffect(() => {
    if (hydrated) return
    const initial = persisted?.initial
    if (initial === undefined) return
    if (!dirty.current) setState(applyStored(initial, defaults, bounds))
    setHydrated(true)
  }, [hydrated, persisted?.initial, defaults, bounds])

  useEffect(() => {
    if (!hydrated || !dirty.current) return
    saveRef.current?.(state)
  }, [hydrated, state])

  const update = useCallback((next: (current: LayoutState) => LayoutState) => {
    dirty.current = true
    setState(next)
  }, [])

  const leftToggle = useCallback(() => {
    update(current => ({ ...current, leftOpen: !current.leftOpen }))
  }, [update])
  const leftOpenPanel = useCallback(() => {
    update(current => current.leftOpen ? current : { ...current, leftOpen: true })
  }, [update])
  const leftClose = useCallback(() => {
    update(current => current.leftOpen ? { ...current, leftOpen: false } : current)
  }, [update])
  const leftSetWidth = useCallback((px: number) => {
    const width = clampWidth(px, leftMinWidth, leftMaxWidth)
    update(current => current.leftWidth === width ? current : { ...current, leftWidth: width })
  }, [leftMinWidth, leftMaxWidth, update])

  const rightToggle = useCallback(() => {
    update(current => {
      if (current.rightOpen) return current.fullscreen ? { ...current, rightOpen: false, fullscreen: false } : { ...current, rightOpen: false }
      return { ...current, rightOpen: true }
    })
  }, [update])
  const rightOpenPanel = useCallback(() => {
    update(current => current.rightOpen ? current : { ...current, rightOpen: true })
  }, [update])
  const rightClose = useCallback(() => {
    update(current => current.rightOpen || current.fullscreen ? { ...current, rightOpen: false, fullscreen: false } : current)
  }, [update])
  const rightSetWidth = useCallback((px: number) => {
    const width = clampWidth(px, rightMinWidth, rightMaxWidth)
    update(current => (current.rightWidth === width && current.splitRestoreWidth === null
      ? current
      : { ...current, rightWidth: width, splitRestoreWidth: null }))
  }, [rightMinWidth, rightMaxWidth, update])
  const openTab = useCallback((tabId?: string) => {
    update(current => (
      current.rightOpen && (tabId === undefined || current.activeTabId === tabId)
        ? current
        : { ...current, rightOpen: true, ...(tabId === undefined ? {} : { activeTabId: tabId }) }
    ))
  }, [update])
  const setActiveTab = useCallback((tabId: string | null) => {
    update(current => current.activeTabId === tabId ? current : { ...current, activeTabId: tabId })
  }, [update])
  const setSecondaryActiveTab = useCallback((tabId: string | null) => {
    update(current => current.secondaryActiveTabId === tabId ? current : { ...current, secondaryActiveTabId: tabId })
  }, [update])
  const setSplit = useCallback((split: boolean) => {
    update(current => {
      if (current.split === split) return current
      if (split) {
        if (current.rightWidth < splitMinWidth) {
          return { ...current, split: true, rightWidth: splitMinWidth, splitRestoreWidth: current.rightWidth }
        }
        return { ...current, split: true, splitRestoreWidth: null }
      }
      const restored = current.splitRestoreWidth === null
        ? current.rightWidth
        : clampWidth(current.splitRestoreWidth, rightMinWidth, rightMaxWidth)
      return { ...current, split: false, splitRestoreWidth: null, rightWidth: restored }
    })
  }, [rightMinWidth, rightMaxWidth, splitMinWidth, update])
  const setSplitRatio = useCallback((ratio: number) => {
    const next = clampSplitRatio(ratio)
    update(current => current.splitRatio === next ? current : { ...current, splitRatio: next })
  }, [update])
  const setFullscreen = useCallback((fullscreen: boolean) => {
    update(current => {
      if (current.fullscreen === fullscreen && (!fullscreen || current.rightOpen)) return current
      return { ...current, rightOpen: fullscreen ? true : current.rightOpen, fullscreen }
    })
  }, [update])
  const toggleFullscreen = useCallback(() => {
    update(current => ({ ...current, rightOpen: true, fullscreen: !current.fullscreen }))
  }, [update])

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
    secondaryActiveTabId: state.secondaryActiveTabId,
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
    state.rightOpen, state.rightWidth, state.activeTabId, state.secondaryActiveTabId, state.split, state.splitRatio, state.fullscreen,
    rightMinWidth, rightMaxWidth, rightId, rightToggle, rightOpenPanel, rightClose, rightSetWidth,
    openTab, setActiveTab, setSecondaryActiveTab, setSplit, setSplitRatio, setFullscreen, toggleFullscreen,
  ])

  return useMemo<ThreeColumnLayoutController>(() => ({
    left,
    right,
    minMainWidth,
    sidebarAutoCollapseWidth,
  }), [left, right, minMainWidth, sidebarAutoCollapseWidth])
}
