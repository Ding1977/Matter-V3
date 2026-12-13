/**
 * Selectable theme families and the display metadata the picker needs.
 *
 * @module @dsh/ui-appearance/catalog
 */

import { DEFAULT_THEME_ID } from "./settings.ts"
import { OPENCODE_THEMES } from "./themes.generated.ts"
import type { OpenCodeThemeFile, ThemeFamily, ThemeSwatch } from "./types.ts"

/** DSH default remains first and applies no overrides. */
export const DSH_THEME: ThemeFamily = Object.freeze({
  id: DEFAULT_THEME_ID,
  name: "DSH",
  collection: "dsh",
  swatches: Object.freeze({
    light: ["var(--dsw-static-neutral-bluish-00)", "var(--dsw-static-neutral-bluish-1000)", "var(--dsw-static-deepseek-500)"] as ThemeSwatch,
    dark: ["var(--dsw-static-neutral-bluish-950)", "var(--dsw-static-neutral-bluish-50)", "var(--dsw-static-deepseek-450)"] as ThemeSwatch,
  }),
})

/** First-release OpenCode order; Dune is required. */
const RELEASE_ORDER = ["oc-2", "dune", "nord", "catppuccin", "tokyonight", "gruvbox", "solarized", "github"] as const

/** Swatches derived from one vendored theme. */
function swatchesOf(theme: OpenCodeThemeFile): Readonly<Record<"light" | "dark", ThemeSwatch>> {
  return Object.freeze({
    light: [theme.light.palette.neutral, theme.light.palette.ink, theme.light.palette.interactive ?? theme.light.palette.primary] as ThemeSwatch,
    dark: [theme.dark.palette.neutral, theme.dark.palette.ink, theme.dark.palette.interactive ?? theme.dark.palette.primary] as ThemeSwatch,
  })
}

/** Convert one vendored file into a selectable family. */
function familyOf(theme: OpenCodeThemeFile): ThemeFamily {
  return Object.freeze({
    id: `opencode:${theme.id}`,
    name: theme.name,
    collection: "opencode" as const,
    swatches: swatchesOf(theme),
    source: theme,
  })
}

/** Vendored themes in release order, then any later additions alphabetically. */
function orderedThemes(): readonly OpenCodeThemeFile[] {
  const byId = new Map(OPENCODE_THEMES.map((theme) => [theme.id, theme] as const))
  const ordered = RELEASE_ORDER.flatMap((id) => {
    const theme = byId.get(id)
    if (theme === undefined) return []
    byId.delete(id)
    return [theme]
  })
  return [...ordered, ...[...byId.values()].sort((left, right) => left.name.localeCompare(right.name))]
}

/** All selectable families: DSH default plus the first-release OpenCode set. */
export const THEME_FAMILIES: readonly ThemeFamily[] = Object.freeze([
  DSH_THEME,
  ...orderedThemes().map(familyOf),
])

/** Resolve one family by id. */
export function themeFamily(id: string): ThemeFamily | undefined {
  return THEME_FAMILIES.find((family) => family.id === id)
}

/** Filter families by display name or id. */
export function filterThemes(query: string): readonly ThemeFamily[] {
  const normalized = query.trim().toLowerCase()
  if (normalized.length === 0) return THEME_FAMILIES
  return THEME_FAMILIES.filter((family) => family.name.toLowerCase().includes(normalized) || family.id.toLowerCase().includes(normalized))
}

/** Ids that must exist in the first release. */
export const REQUIRED_THEME_IDS = Object.freeze(["dsh", "opencode:dune"] as const)
