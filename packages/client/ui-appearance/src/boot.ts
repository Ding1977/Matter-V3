/**
 * Pre-application index rows for the selected appearance theme.
 *
 * @module @matter/ui-appearance/boot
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

/** Marker that lets the Client remove the pre-application style after it applies the live layer. */
export const BOOT_STYLE_MARKER = "/*ui-appearance:boot*/"

/** Product title pinned into the browser tab for Matter V3. */
export const PRODUCT_TITLE = "Matter v3"

const cache = new Map<string, readonly AppearanceIndexInjection[]>()

/**
 * Remove the pre-application style after the Client has applied the live
 * token layer. Otherwise a switch back to `dsh` would leave the old theme's
 * head declarations in place.
 * @param root - document or test root to scan.
 */
export function removeBootAppearanceStyles(root: ParentNode): void {
  for (const style of root.querySelectorAll("style")) {
    if (style.textContent?.includes(BOOT_STYLE_MARKER) === true) style.remove()
  }
}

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
    : `${BOOT_STYLE_MARKER}html body{${declarations(tokens, "light")}}html body[data-ds-dark-theme]{${declarations(tokens, "dark")}}`
  const script = `(() => {
  const title = ${JSON.stringify(PRODUCT_TITLE)};
  document.documentElement.dataset.uiAppearanceTheme = ${JSON.stringify(resolved)};
  const descriptor = Object.getOwnPropertyDescriptor(Document.prototype, "title");
  if (descriptor !== undefined && typeof descriptor.get === "function" && typeof descriptor.set === "function") {
    try {
      Object.defineProperty(Document.prototype, "title", {
        configurable: true,
        enumerable: descriptor.enumerable,
        get() { return title; },
        set() { descriptor.set.call(this, title); },
      });
    } catch {}
  }
  document.title = title;
})()`
  const rows: AppearanceIndexInjection[] = [
    ...(style.length === 0 ? [] : [{ kind: "style" as const, text: style }]),
    { kind: "script" as const, placement: "body" as const, text: script },
  ]
  cache.set(resolved, rows)
  return rows
}
