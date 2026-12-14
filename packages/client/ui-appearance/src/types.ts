/**
 * Shared appearance types for the Matter V3 theme plugin.
 *
 * @module @matter/ui-appearance/types
 */

/** One supported color scheme. */
export type ColorScheme = "light" | "dark"

/** OpenCode palette seeds. */
export interface OpenCodePalette {
  /** Background and neutral ink seed. */
  neutral: string
  /** Foreground and border seed. */
  ink: string
  /** Brand or emphasis seed. */
  primary: string
  /** Secondary emphasis seed. */
  accent?: string
  /** Success state seed. */
  success: string
  /** Warning state seed. */
  warning: string
  /** Error state seed. */
  error: string
  /** Informational state seed. */
  info: string
  /** Interactive action seed; falls back to primary. */
  interactive?: string
  /** Added-line seed; falls back to success. */
  diffAdd?: string
  /** Removed-line seed; falls back to error. */
  diffDelete?: string
}

/** One OpenCode light or dark variant. */
export interface OpenCodeThemeVariant {
  /** Palette seeds. */
  palette: OpenCodePalette
  /** Per-token author overrides. */
  overrides?: Readonly<Record<string, string>>
  /** OpenCode v2 overrides; only known mappings are consumed. */
  v2Overrides?: Readonly<Record<string, string>>
}

/** One vendored OpenCode theme file. */
export interface OpenCodeThemeFile {
  /** Stable OpenCode id. */
  id: string
  /** Display name. */
  name: string
  /** Light variant. */
  light: OpenCodeThemeVariant
  /** Dark variant. */
  dark: OpenCodeThemeVariant
}

/** One token value for both color schemes. */
export interface ThemeTokenModes {
  /** Value applied while the light palette is active. */
  light: string
  /** Value applied while the dark palette is active. */
  dark: string
}

/** Token overrides keyed by CSS custom property. */
export type ThemeTokenOverrides = Record<string, ThemeTokenModes>

/** Three-color preview used by the theme picker. */
export type ThemeSwatch = readonly [background: string, foreground: string, accent: string]

/** A user-selectable theme family. */
export interface ThemeFamily {
  /** Stable family id persisted in settings. */
  id: string
  /** User-visible name. */
  name: string
  /** Product collection used for grouping. */
  collection: "dsh" | "opencode"
  /** Preview colors for both schemes. */
  swatches: Readonly<Record<ColorScheme, ThemeSwatch>>
  /** Vendored OpenCode data; absent for the DSH default. */
  source?: OpenCodeThemeFile
}
