/**
 * Durable appearance settings owned by the Matter V3 plugin.
 *
 * @module @dsh/ui-appearance/settings
 */

/** Settings namespace persisted by the Host settings document. */
export const APPEARANCE_SETTINGS_NAMESPACE = "matter-appearance"

/** Field carrying the selected theme family id. */
export const APPEARANCE_THEME_FIELD = "theme"

/** Theme family id that applies no token overrides. */
export const DEFAULT_THEME_ID = "dsh"

/** Durable appearance section. */
export interface AppearanceSettings {
  /** Selected theme family id. */
  theme: string
}

/** Values used before the Host document is available. */
export const DEFAULT_APPEARANCE_SETTINGS: AppearanceSettings = Object.freeze({
  theme: DEFAULT_THEME_ID,
})

/** Accepted theme id shape; the catalog still checks membership. */
const THEME_ID_PATTERN = /^[a-z0-9][a-z0-9:_-]{0,63}$/u

/**
 * Narrow one stored or requested theme id to a persistable value.
 * @param value - candidate crossing a settings or UI boundary.
 * @returns the id, or `undefined` when it is not a valid shape.
 */
export function normalizeThemeId(value: unknown): string | undefined {
  return typeof value === "string" && THEME_ID_PATTERN.test(value) ? value : undefined
}

/**
 * Read one accepted settings section with a safe fallback.
 * @param value - Host-provided settings section.
 * @returns the accepted section, using the default when absent.
 */
export function readAppearanceSettings(value: AppearanceSettings | undefined): AppearanceSettings {
  if (value === undefined) return DEFAULT_APPEARANCE_SETTINGS
  const theme = normalizeThemeId(value.theme)
  return Object.freeze({ theme: theme ?? DEFAULT_THEME_ID })
}
