import {
  useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject,
} from "react"
import css from "./RightRail.module.css"

/**
 * Mark an overflow container as actively scrolling for a short idle window.
 * Ghost scrollbar styles reveal their thumb only while `[data-scrolling]` is set
 * (or when keyboard focus is inside), so resting pages stay clean.
 */
export function useGhostScrollbar<T extends HTMLElement>(idleMs = 900): { readonly ref: RefObject<T | null>; readonly onScroll: () => void } {
  const ref = useRef<T>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => {
    if (timer.current !== null) clearTimeout(timer.current)
  }, [])
  const onScroll = useCallback(() => {
    const element = ref.current
    if (element === null) return
    element.dataset.scrolling = "true"
    if (timer.current !== null) clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      timer.current = null
      delete element.dataset.scrolling
    }, idleMs)
  }, [idleMs])
  return { ref, onScroll }
}

/** All visible copy and accessible names come from the consuming feature. */
export interface RightRailLabels {
  readonly expandAria: string
  readonly collapseAria: string
  readonly tabsAria: string
  readonly emptyTitle?: string
  readonly emptyBody?: string
}

/** One reusable rail tab. Content stays owned by the consuming feature. */
export interface RightRailTab {
  readonly id: string
  readonly title: ReactNode
  readonly icon?: ReactNode
  readonly content: ReactNode
  /** Keep the visited body mounted across tab switches and rail close. */
  readonly keepMounted?: boolean
}

/** The state a page keeps for exactly one right rail. */
export interface RightRailController {
  readonly open: boolean
  readonly activeTabId: string | null
  readonly width: number
  /** Stable id of the panel region: use it for toggle/trigger aria-controls. */
  readonly panelId: string
  readonly toggle: () => void
  readonly close: () => void
  /** Open the rail and (when given) select that tab. */
  readonly openTab: (tabId?: string) => void
  readonly setActiveTab: (tabId: string | null) => void
  readonly setWidth: (px: number) => void
}

export interface UseRightRailOptions {
  readonly defaultOpen?: boolean
  readonly defaultTab?: string | null
  readonly defaultWidth?: number
  readonly minWidth?: number
  readonly maxWidth?: number
  /** Optional localStorage key for { open, activeTabId, width } of this page instance. */
  readonly storageKey?: string
}

interface RailState {
  readonly open: boolean
  readonly activeTabId: string | null
  readonly width: number
}

interface StoredRail {
  readonly open?: unknown
  readonly activeTabId?: unknown
  readonly width?: unknown
}

const DEFAULT_WIDTH = 360
const DEFAULT_MIN_WIDTH = 300
const DEFAULT_MAX_WIDTH = 520
/** Main area kept free by a push layout, matching DSH's 390px baseline. */
const DEFAULT_MIN_MAIN_WIDTH = 390

function clampWidth(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return Math.round(min)
  return Math.min(max, Math.max(min, Math.round(value)))
}

function readStored(key: string | undefined): StoredRail {
  if (key === undefined || typeof window === "undefined") return {}
  try {
    const raw = window.localStorage.getItem(key)
    if (raw === null) return {}
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === "object" && parsed !== null ? parsed as StoredRail : {}
  } catch {
    return {}
  }
}

/**
 * Per-page state for the current rail. It is deliberately not a global singleton:
 * features own their own instance and can call openTab from their own triggers.
 */
export function useRightRail(options: UseRightRailOptions = {}): RightRailController {
  const defaultWidth = options.defaultWidth ?? DEFAULT_WIDTH
  const minWidth = options.minWidth ?? DEFAULT_MIN_WIDTH
  const maxWidth = options.maxWidth ?? DEFAULT_MAX_WIDTH
  const panelId = useId()
  const [state, setState] = useState<RailState>(() => {
    const stored = readStored(options.storageKey)
    const open = typeof stored.open === "boolean" ? stored.open : (options.defaultOpen ?? false)
    const activeTabId = typeof stored.activeTabId === "string"
      ? stored.activeTabId
      : stored.activeTabId === null ? null : (options.defaultTab ?? null)
    const width = typeof stored.width === "number"
      ? clampWidth(stored.width, minWidth, maxWidth)
      : clampWidth(defaultWidth, minWidth, maxWidth)
    return { open, activeTabId, width }
  })

  useEffect(() => {
    if (options.storageKey === undefined || typeof window === "undefined") return
    try {
      window.localStorage.setItem(options.storageKey, JSON.stringify(state))
    } catch {
      // Storage may be unavailable or full; the live rail remains usable.
    }
  }, [options.storageKey, state])

  const toggle = useCallback(() => {
    setState(current => ({ ...current, open: !current.open }))
  }, [])
  const close = useCallback(() => {
    setState(current => current.open ? { ...current, open: false } : current)
  }, [])
  const openTab = useCallback((tabId?: string) => {
    setState(current => (
      current.open && (tabId === undefined || current.activeTabId === tabId)
        ? current
        : { ...current, open: true, ...(tabId === undefined ? {} : { activeTabId: tabId }) }
    ))
  }, [])
  const setActiveTab = useCallback((tabId: string | null) => {
    setState(current => current.activeTabId === tabId ? current : { ...current, activeTabId: tabId })
  }, [])
  const setWidth = useCallback((px: number) => {
    const width = clampWidth(px, minWidth, maxWidth)
    setState(current => current.width === width ? current : { ...current, width })
  }, [minWidth, maxWidth])

  return useMemo(() => ({
    ...state, panelId, toggle, close, openTab, setActiveTab, setWidth,
  }), [state, panelId, toggle, close, openTab, setActiveTab, setWidth])
}

export interface RightRailLayoutProps {
  readonly rail: RightRailController
  /** Main-panel content. It owns the main column's scroll. */
  readonly children: ReactNode
  /** The RightRail element rendered beside main content. */
  readonly railElement: ReactNode
  readonly className?: string
  readonly mainClassName?: string
  /** Width that must remain available to main before switching to overlay. */
  readonly minMainWidth?: number
}

/**
 * Whether an open rail must overlay main instead of pushing it narrower than
 * the caller's usable main width. A 0 width is an unmeasured/SSR frame.
 */
export function railNeedsOverlay(
  frameWidth: number,
  railWidth: number,
  minMainWidth: number = DEFAULT_MIN_MAIN_WIDTH,
): boolean {
  if (!Number.isFinite(frameWidth) || frameWidth <= 0) return false
  return frameWidth - railWidth < minMainWidth
}

/**
 * Bounded main-panel frame. The frame's width is measured against the actual
 * rail width; when the remaining main would fall below `minMainWidth`, the rail
 * overlays and main becomes inert/aria-hidden while covered.
 */
export function RightRailLayout(props: RightRailLayoutProps) {
  const frameRef = useRef<HTMLDivElement>(null)
  const mainScroll = useGhostScrollbar<HTMLDivElement>()
  const [frameWidth, setFrameWidth] = useState(0)
  const minMainWidth = props.minMainWidth ?? DEFAULT_MIN_MAIN_WIDTH

  useLayoutEffect(() => {
    const frame = frameRef.current
    if (frame === null) return
    const measure = (): void => { setFrameWidth(frame.getBoundingClientRect().width) }
    measure()
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure)
      return () => { window.removeEventListener("resize", measure) }
    }
    const observer = new ResizeObserver(entries => {
      const width = entries[0]?.contentRect.width
      setFrameWidth(width === undefined ? frame.getBoundingClientRect().width : width)
    })
    observer.observe(frame)
    return () => { observer.disconnect() }
  }, [])

  const overlay = railNeedsOverlay(frameWidth, props.rail.width, minMainWidth)
  const coverMain = overlay && props.rail.open
  const style = { "--matter-right-rail-width": `${props.rail.width}px` } as CSSProperties
  return (
    <div
      ref={frameRef}
      className={cx(css.frame, props.className)}
      style={style}
      data-matter-right-rail-frame=""
      data-matter-rail-mode={overlay ? "overlay" : "push"}
    >
      <div className={css.layout} data-matter-rail-open={props.rail.open ? "true" : "false"}>
        <div
          ref={mainScroll.ref}
          onScroll={mainScroll.onScroll}
          className={cx(css.main, props.mainClassName)}
          inert={coverMain ? true : undefined}
          aria-hidden={coverMain ? true : undefined}
          data-matter-rail-isolated={coverMain ? "true" : undefined}
        >{props.children}</div>
        {props.railElement}
      </div>
    </div>
  )
}

export interface RightRailToggleProps {
  readonly rail: RightRailController
  readonly labels: Pick<RightRailLabels, "expandAria">
  readonly className?: string
}

/**
 * Main-panel header button. Mirror the official ExpandButton: it opens a closed
 * rail and is hidden while the rail is open; the strip's last control collapses it.
 * In the narrow overlay layout CSS keeps the disabled button's footprint.
 */
export function RightRailToggle(props: RightRailToggleProps) {
  const { rail, labels } = props
  return (
    <button
      type="button"
      className={cx(css.toggle, props.className)}
      data-right-rail-toggle=""
      data-open={rail.open ? "true" : "false"}
      disabled={rail.open}
      aria-controls={rail.panelId}
      aria-expanded={rail.open}
      aria-label={labels.expandAria}
      title={labels.expandAria}
      onClick={rail.toggle}
    >
      <PanelGlyph />
    </button>
  )
}

export interface RightRailProps {
  readonly rail: RightRailController
  readonly tabs: readonly RightRailTab[]
  readonly labels: RightRailLabels
  /** Overrides the tab list's accessible name for the surrounding landmark. */
  readonly ariaLabel?: string
  readonly className?: string
}

/**
 * Token-only right rail chrome: one tab strip, a single scrolling body, and a
 * guide-like empty state. It owns no business data or service subscriptions.
 */
export function RightRail(props: RightRailProps) {
  const { rail, tabs, labels } = props
  const baseId = useId()
  const bodyScroll = useGhostScrollbar<HTMLDivElement>()
  const tabRefs = useRef(new Map<string, HTMLButtonElement>())
  const collapseRef = useRef<HTMLButtonElement>(null)
  const wasOpen = useRef(rail.open)
  const restoreFocusOnClose = useRef(false)
  const [visited, setVisited] = useState<ReadonlySet<string>>(() => new Set())
  const activeTab = tabs.find(tab => tab.id === rail.activeTabId) ?? tabs[0]

  useEffect(() => {
    if (!rail.open || activeTab === undefined) return
    setVisited(current => current.has(activeTab.id) ? current : new Set(current).add(activeTab.id))
  }, [rail.open, activeTab])

  useEffect(() => {
    const previouslyOpen = wasOpen.current
    wasOpen.current = rail.open
    if (rail.open && !previouslyOpen) {
      // Like the official right Sidebar, opening moves focus into the visible
      // pane: its active tab, or the collapse control for an empty guide.
      if (activeTab !== undefined) tabRefs.current.get(activeTab.id)?.focus()
      else collapseRef.current?.focus()
    } else if (!rail.open && previouslyOpen && restoreFocusOnClose.current) {
      restoreFocusOnClose.current = false
      const toggles = document.querySelectorAll<HTMLButtonElement>("[data-right-rail-toggle]")
      const toggle = [...toggles].find(element => element.getAttribute("aria-controls") === rail.panelId)
      toggle?.focus()
    }
  }, [rail.open, rail.panelId, activeTab])

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    let next: number | undefined
    if (event.key === "ArrowRight") next = (index + 1) % tabs.length
    else if (event.key === "ArrowLeft") next = (index - 1 + tabs.length) % tabs.length
    else if (event.key === "Home") next = 0
    else if (event.key === "End") next = tabs.length - 1
    if (next === undefined) return
    event.preventDefault()
    const target = tabs[next]
    if (target !== undefined) tabRefs.current.get(target.id)?.focus()
  }

  const narrow = tabs.length === 1 ? css.tabQuiet : undefined
  const panelKey = (id: string): string => `${baseId}-panel-${id}`
  const tabKey = (id: string): string => `${baseId}-tab-${id}`

  return (
    <aside
      id={rail.panelId}
      className={cx(css.rail, props.className)}
      hidden={!rail.open}
      aria-label={props.ariaLabel ?? labels.tabsAria}
      data-matter-right-rail=""
    >
      <div className={css.tabStrip}>
        {tabs.length > 0 && (
          <div className={css.tabList} role="tablist" aria-label={labels.tabsAria}>
            {tabs.map((tab, index) => {
              const selected = tab.id === activeTab?.id
              return (
                <button
                  key={tab.id}
                  ref={(element) => {
                    if (element === null) tabRefs.current.delete(tab.id)
                    else tabRefs.current.set(tab.id, element)
                  }}
                  id={tabKey(tab.id)}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-controls={panelKey(tab.id)}
                  tabIndex={selected ? 0 : -1}
                  className={cx(css.tab, narrow, selected && css.tabActive)}
                  onClick={() => { rail.setActiveTab(tab.id) }}
                  onKeyDown={(event) => { onTabKeyDown(event, index) }}
                >
                  {tab.icon !== undefined && <span className={css.tabIcon} aria-hidden="true">{tab.icon}</span>}
                  <span className={css.tabTitle}>{tab.title}</span>
                </button>
              )
            })}
          </div>
        )}
        {tabs.length === 0 && <div className={css.tabList} />}
        <button
          ref={collapseRef}
          type="button"
          className={css.collapseButton}
          aria-label={labels.collapseAria}
          title={labels.collapseAria}
          onClick={() => {
            restoreFocusOnClose.current = true
            rail.close()
          }}
        >
          <PanelGlyph />
        </button>
      </div>
      <div ref={bodyScroll.ref} onScroll={bodyScroll.onScroll} className={css.body}>
        {activeTab === undefined ? (
          <div className={css.empty}>
            <span className={css.emptyIcon} aria-hidden="true"><PanelGlyph size={24} /></span>
            {labels.emptyTitle !== undefined && <p className={css.emptyTitle}>{labels.emptyTitle}</p>}
            {labels.emptyBody !== undefined && <p className={css.emptyBody}>{labels.emptyBody}</p>}
          </div>
        ) : (
          tabs.map(tab => {
            const selected = tab.id === activeTab.id
            const retained = tab.keepMounted === true && visited.has(tab.id)
            // Closing hides the rail and unmounts ordinary bodies, so their
            // effects stop. Only an explicitly retained body stays mounted.
            if (!retained && (!rail.open || !selected)) return null
            return (
              <div
                key={tab.id}
                id={panelKey(tab.id)}
                role="tabpanel"
                aria-labelledby={tabKey(tab.id)}
                hidden={!selected}
                tabIndex={0}
                className={css.tabPanel}
              >
                {tab.content}
              </div>
            )
          })
        )}
      </div>
    </aside>
  )
}

function PanelGlyph(props: { readonly size?: number }): ReactNode {
  const size = props.size ?? 15
  return (
    <svg
      width={size}
      height={size}
      className={css.panelGlyph}
      data-icon="dsw-icon-panel-left-outline-regular"
      aria-hidden="true"
    >
      <use href="#dsw-icon-panel-left-outline-regular" />
    </svg>
  )
}

function cx(...names: readonly (string | undefined | false)[]): string {
  return names.filter((name): name is string => typeof name === "string" && name !== "").join(" ")
}
