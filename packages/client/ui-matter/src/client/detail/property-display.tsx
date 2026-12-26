/**
 * Property-block display style: `standard` keeps the existing roomy rows and
 * `compact` follows Linear's dense two-column property list. The preference is
 * one user-level setting shared by issue, project and document detail pages,
 * persisted in localStorage under `matter.detail.propertiesDisplay` and synced
 * through a same-page browser event so every mounted detail view updates at
 * once. Storage failures fall back to the standard style.
 *
 * @module @matter/ui-matter/client/detail/property-display
 */

import { createContext, useCallback, useContext, useSyncExternalStore, type ReactNode } from "react"
import type { DetailFieldsDisplay } from "../templates/detail-template.tsx"

/** localStorage key for the property-block display style. */
export const PROPERTIES_DISPLAY_STORAGE_KEY = "matter.detail.propertiesDisplay"
/** Browser event name that notifies subscribers in the same page. */
const PROPERTIES_DISPLAY_EVENT = "matter:properties-display"

/** Display style of detail property blocks. */
export type PropertiesDisplayMode = DetailFieldsDisplay

/** Styles offered in the detail display panel, default first. */
export const PROPERTIES_DISPLAY_MODES: readonly PropertiesDisplayMode[] = ["standard", "compact"]

/** Default display style preserves the existing standard layout. */
export const PROPERTIES_DISPLAY_DEFAULT_MODE: PropertiesDisplayMode = "standard"

/**
 * Normalize untrusted input onto one of the two supported modes.
 * @param value - stored or user-provided value.
 * @returns normalized display style.
 */
export function normalizePropertiesDisplayMode(value: unknown): PropertiesDisplayMode {
  return value === "compact" ? "compact" : "standard"
}

/**
 * Read the stored display style.
 * @returns stored style, or the standard default.
 */
export function readPropertiesDisplayMode(): PropertiesDisplayMode {
  try {
    const raw = globalThis.localStorage?.getItem(PROPERTIES_DISPLAY_STORAGE_KEY)
    if (raw !== null && raw !== undefined && raw !== "") return normalizePropertiesDisplayMode(raw)
  } catch {
    // Storage is blocked: the default style applies this session.
  }
  return PROPERTIES_DISPLAY_DEFAULT_MODE
}

/**
 * Persist the display style and notify same-page subscribers.
 * @param mode - display style to store.
 */
export function writePropertiesDisplayMode(mode: PropertiesDisplayMode): void {
  const next = normalizePropertiesDisplayMode(mode)
  try {
    globalThis.localStorage?.setItem(PROPERTIES_DISPLAY_STORAGE_KEY, next)
  } catch {
    // Storage is blocked: the style still applies for this session through the event.
  }
  try {
    globalThis.dispatchEvent(new Event(PROPERTIES_DISPLAY_EVENT))
  } catch {
    // No window (tests / SSR): the in-memory React state still updates.
  }
}

function subscribePropertiesDisplay(onChange: () => void): () => void {
  if (typeof globalThis.addEventListener !== "function") return () => undefined
  globalThis.addEventListener(PROPERTIES_DISPLAY_EVENT, onChange)
  return () => { globalThis.removeEventListener(PROPERTIES_DISPLAY_EVENT, onChange) }
}

/** Shared property-block display preference and setter. */
export interface PropertiesDisplayPreference {
  /** Active display style. */
  readonly mode: PropertiesDisplayMode
  /** Styles offered in display settings. */
  readonly modes: readonly PropertiesDisplayMode[]
  /** Set the display style preference. */
  readonly setMode: (mode: PropertiesDisplayMode) => void
}

/**
 * Read and update the user-level property display preference.
 * @returns active mode, offered modes and setter.
 */
export function usePropertiesDisplayMode(): PropertiesDisplayPreference {
  const mode = useSyncExternalStore(
    subscribePropertiesDisplay,
    readPropertiesDisplayMode,
    () => PROPERTIES_DISPLAY_DEFAULT_MODE,
  )
  const setMode = useCallback((next: PropertiesDisplayMode) => {
    writePropertiesDisplayMode(next)
  }, [])
  return { mode, modes: PROPERTIES_DISPLAY_MODES, setMode }
}

const DetailPropertiesDisplayContext = createContext<PropertiesDisplayMode>(PROPERTIES_DISPLAY_DEFAULT_MODE)

/**
 * Provide the active property display style to detail blocks.
 * @param props - active mode and block subtree.
 * @returns context provider element.
 */
export function DetailPropertiesDisplayProvider(props: {
  readonly mode: PropertiesDisplayMode
  readonly children: ReactNode
}): ReactNode {
  return (
    <DetailPropertiesDisplayContext.Provider value={props.mode}>
      {props.children}
    </DetailPropertiesDisplayContext.Provider>
  )
}

/**
 * Read the active property display style inside a detail display controller.
 * Standalone properties blocks outside a controller receive `standard`.
 * @returns active display style.
 */
export function useDetailPropertiesDisplayMode(): PropertiesDisplayMode {
  return useContext(DetailPropertiesDisplayContext)
}
