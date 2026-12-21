/**
 * Property icon overrides and recent icon history, persisted in localStorage.
 * Fixed fields and custom properties share the same per-key override map; an
 * absent entry renders the field kind's default Lucide glyph.
 *
 * @module @matter/ui-matter/client/property-icon-store
 */

/** localStorage key for property icon overrides. */
const ICONS_KEY = "matter.ui-matter.property-icons.v1"

/** localStorage key for the recent icon row. */
const RECENT_KEY = "matter.ui-matter.icon-recent.v1"

/** Maximum icons kept in the recent row. */
const RECENT_LIMIT = 8

type Listener = () => void

const listeners = new Set<Listener>()

function readJson(key: string): unknown {
  try {
    const raw = globalThis.localStorage?.getItem(key)
    return raw === null || raw === undefined ? undefined : JSON.parse(raw)
  } catch {
    return undefined
  }
}

function readOverrides(): Readonly<Record<string, string>> {
  const raw = readJson(ICONS_KEY)
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return {}
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === "string" && value !== "") out[key] = value
  }
  return out
}

function readRecent(): readonly string[] {
  const raw = readJson(RECENT_KEY)
  if (!Array.isArray(raw)) return []
  return raw.filter((entry): entry is string => typeof entry === "string" && entry !== "").slice(0, RECENT_LIMIT)
}

let overrides: Readonly<Record<string, string>> = readOverrides()
let recent: readonly string[] = readRecent()

function emit(): void {
  for (const listener of [...listeners]) listener()
}

function persist(key: string, value: unknown): void {
  try {
    globalThis.localStorage?.setItem(key, JSON.stringify(value))
  } catch {
    // Storage is optional; the in-memory snapshot keeps working this session.
  }
}

/** Subscribe to icon override or recent-history changes. */
export function subscribePropertyIcons(listener: Listener): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Current icon override map snapshot (stable between writes). */
export function getPropertyIconSnapshot(): Readonly<Record<string, string>> {
  return overrides
}

/** Recent icon ids snapshot (stable between writes). */
export function getRecentIconSnapshot(): readonly string[] {
  return recent
}

/** Icon override for one property key, or undefined for the default glyph. */
export function getPropertyIcon(propertyKey: string): string | undefined {
  return overrides[propertyKey]
}

/** Set or clear one property's icon override. */
export function setPropertyIcon(propertyKey: string, icon: string | undefined): void {
  if (icon === undefined || icon === "") {
    if (!(propertyKey in overrides)) return
    const next = { ...overrides }
    delete next[propertyKey]
    overrides = next
  } else {
    if (overrides[propertyKey] === icon) return
    overrides = { ...overrides, [propertyKey]: icon }
  }
  persist(ICONS_KEY, overrides)
  emit()
}

/** Remember one chosen icon as the most recent entry. */
export function pushRecentIcon(icon: string): void {
  if (icon === "") return
  const next = [icon, ...recent.filter(entry => entry !== icon)].slice(0, RECENT_LIMIT)
  if (next.length === recent.length && next.every((entry, index) => entry === recent[index])) return
  recent = next
  persist(RECENT_KEY, recent)
  emit()
}
