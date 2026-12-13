/**
 * Pre-application index rows for the selected appearance theme.
 *
 * @module @dsh/ui-appearance/boot
 */

import { themeFamily } from "./catalog.ts"
import { materializeThemeFamily } from "./materialize.ts"
import { DEFAULT_THEME_ID, normalizeThemeId } from "./settings.ts"
import type { ThemeTokenOverrides } from "./types.ts"

/** Index row shape consumed by the DSH host webserver. */
export interface AppearanceIndexInjection {
  /** Inline style or script. */
  kind: "style" | "script"
  /** Script placement; style rows omit it. */
  placement?: "body"
  /** Row content. */
  text: string
}

/** Reject values that could terminate a declaration or the style element. */
function safeCssValue(value: string): boolean {
  return value.length <= 240 && !/[;{}<>]/u.test(value)
}

/** Render one scheme's declarations. */
function declarations(tokens: ThemeTokenOverrides, scheme: "light" | "dark"): string {
  return Object.entries(tokens)
    .filter(([, pair]) => safeCssValue(pair[scheme]))
    .map(([name, pair]) => `${name}:${pair[scheme]};`)
    .join("")
}

const cache = new Map<string, readonly AppearanceIndexInjection[]>()

/**
 * Build index rows for one theme id. `dsh` emits no token declarations.
 * @param themeId - stored family id; unknown ids fall back to `dsh`.
 * @returns immutable style and body-script rows.
 */
export function bootAppearanceInjections(themeId: string): readonly AppearanceIndexInjection[] {
  const normalized = normalizeThemeId(themeId) ?? DEFAULT_THEME_ID
  const family = themeFamily(normalized)
  const resolved = family?.id ?? DEFAULT_THEME_ID
  const cached = cache.get(resolved)
  if (cached !== undefined) return cached

  const tokens = family === undefined ? {} : materializeThemeFamily(family)
  const style = Object.keys(tokens).length === 0
    ? ""
    : `html body{${declarations(tokens, "light")}}html body[data-ds-dark-theme]{${declarations(tokens, "dark")}}`
  const script = `(() => { document.documentElement.dataset.matterAppearanceTheme = ${JSON.stringify(resolved)} })()`
  const rows: AppearanceIndexInjection[] = [
    ...(style.length === 0 ? [] : [{ kind: "style" as const, text: style }]),
    { kind: "script" as const, placement: "body" as const, text: script },
  ]
  cache.set(resolved, rows)
  return rows
}
