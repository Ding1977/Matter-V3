/**
 * OpenCode palette seeds to DSH token pairs.
 *
 * The bridge intentionally keeps DSH's semantic tokens. It rebuilds the
 * static scales the aliases already consume, then patches the literal aliases
 * that do not reference a static step, and finally applies the author's
 * explicit OpenCode overrides.
 *
 * @module @matter/ui-appearance/materialize
 */

import type {
  ColorScheme,
  OpenCodePalette,
  OpenCodeThemeFile,
  OpenCodeThemeVariant,
  ThemeFamily,
  ThemeTokenModes,
  ThemeTokenOverrides,
} from "./types.ts"

const NEUTRAL_BLUISH_STEPS = [0, 50, 55, 60, 75, 90, 100, 150, 200, 300, 310, 400, 500, 600, 700, 750, 800, 850, 875, 900, 950, 1000] as const
const NEUTRAL_STEPS = [0, 50, 100, 150, 200, 250, 300, 400, 500, 550, 600, 700, 800, 850, 900, 1000] as const

const COLOR_SCALES = {
  deepseek: [50, 100, 200, 300, 400, 450, 500, 600, 800, 900],
  blue: [50, 75, 100, 300, 400, 450, 500, 600, 800, 900, 950],
  green: [100, 400, 500, 900],
  red: [50, 100, 400, 500, 600, 900],
  amber: [100, 400, 500, 600, 900],
  violet: [400, 600],
} as const

/** Mix two colors, keeping the first at `percent`. */
function mix(first: string, second: string, percent: number): string {
  return `color-mix(in oklab, ${first} ${Math.round(percent)}%, ${second})`
}

/** Add alpha to a color. */
function alpha(color: string, percent: number): string {
  return `color-mix(in srgb, ${color} ${Math.round(percent)}%, transparent)`
}

/** Step name with DSH's two-digit zero. */
function stepName(step: number): string {
  return step === 0 ? "00" : String(step)
}

/** DSH's static neutral scale direction: light at 00, dark at 1000. */
function neutralStep(seeded: OpenCodePalette, scheme: ColorScheme, step: number): string {
  if (step === 0) return scheme === "light" ? seeded.neutral : seeded.ink
  if (step === 1000) return scheme === "light" ? seeded.ink : seeded.neutral
  if (scheme === "light") return mix(seeded.ink, seeded.neutral, step / 10)
  return mix(seeded.ink, seeded.neutral, 100 - step / 10)
}

/** Colored scale step: seed at 500, tinted toward the background at low steps and the ink at high steps. */
function colorStep(seed: string, seeded: OpenCodePalette, scheme: ColorScheme, step: number): string {
  const percent = step <= 500 ? 100 - (500 - step) / 10 : 100 - (step - 500) / 10
  return mix(seed, scheme === "light" ? (step <= 500 ? seeded.neutral : seeded.ink) : (step <= 500 ? seeded.ink : seeded.neutral), percent)
}

/** Dark overlay surface used by tooltip, toast, and hovercard in both schemes. */
function darkSurface(seeded: OpenCodePalette, scheme: ColorScheme): string {
  return scheme === "light" ? seeded.ink : mix(seeded.ink, seeded.neutral, 12)
}

/** Safe explicit color: reject values that could escape the declaration. */
function safeColor(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  if (value.length > 120) return undefined
  if (/url\s*\(|var\s*\(|;|\}|\{|@import|javascript:/iu.test(value)) return undefined
  return /^(?:#|rgb|hsl|oklab|oklch|color-mix\()/iu.test(value) ? value : undefined
}

/** Read one author override, falling back when absent or unsafe. */
function override(variant: OpenCodeThemeVariant, name: string): string | undefined {
  return safeColor(variant.overrides?.[name])
}

/** Read one v2 override, falling back when absent or unsafe. */
function v2Override(variant: OpenCodeThemeVariant, name: string): string | undefined {
  return safeColor(variant.v2Overrides?.[name])
}

/** Materialize one scheme into flat CSS custom properties. */
function materializeVariant(theme: OpenCodeThemeFile, scheme: ColorScheme): Record<string, string> {
  const variant = theme[scheme]
  const seeded = variant.palette
  const interactive = seeded.interactive ?? seeded.primary
  const accent = seeded.accent ?? seeded.info
  const diffAdd = seeded.diffAdd ?? seeded.success
  const diffDelete = seeded.diffDelete ?? seeded.error
  const tokens: Record<string, string> = {}

  const put = (name: string, value: string): void => { tokens[name] = value }

  for (const step of NEUTRAL_BLUISH_STEPS) put(`--dsw-static-neutral-bluish-${stepName(step)}`, neutralStep(seeded, scheme, step))
  for (const step of NEUTRAL_STEPS) {
    put(`--dsw-static-neutral-${stepName(step)}`, step === 0 ? "#ffffff" : step === 1000 ? "#000000" : neutralStep(seeded, scheme, step))
  }

  const scales: readonly [string, string, readonly number[]][] = [
    ["deepseek", interactive, COLOR_SCALES.deepseek],
    ["blue", interactive, COLOR_SCALES.blue],
    ["green", seeded.success, COLOR_SCALES.green],
    ["red", seeded.error, COLOR_SCALES.red],
    ["amber", seeded.warning, COLOR_SCALES.amber],
    ["violet", accent, COLOR_SCALES.violet],
  ]
  for (const [name, seed, steps] of scales) {
    for (const step of steps) put(`--dsw-static-${name}-${stepName(step)}`, colorStep(seed, seeded, scheme, step))
  }
  put("--dsw-static-deepseek-700-delete", colorStep(seeded.error, seeded, scheme, 700))
  put("--dsw-static-blue-50p", colorStep(interactive, seeded, scheme, 50))
  put("--dsw-static-green-500-a08", alpha(seeded.success, 8))
  put("--dsw-static-green-500-a12", alpha(seeded.success, 12))
  put("--dsw-static-red-400-a12", alpha(seeded.error, 12))
  put("--dsw-static-red-600-a08", alpha(seeded.error, 8))

  const surface = seeded.neutral
  const raised = (offset: number): string => mix(seeded.ink, surface, offset)
  const foreground = seeded.ink
  const primaryForeground = scheme === "light" ? "#ffffff" : mix(surface, "#000000", 62)

  put("--dsw-alias-bg-base", surface)
  put("--dsw-alias-bg-layer-1", raised(scheme === "light" ? 2 : 4))
  put("--dsw-alias-bg-layer-2", raised(scheme === "light" ? 4 : 7))
  put("--dsw-alias-bg-layer-3", raised(scheme === "light" ? 6 : 10))
  put("--dsw-alias-bg-overlay", raised(scheme === "light" ? 8 : 12))
  put("--dsw-alias-bg-module-platform", raised(scheme === "light" ? 3 : 6))
  put("--dsw-alias-bg-multi-select", raised(scheme === "light" ? 5 : 8))
  put("--dsw-alias-bg-skeleton", alpha(foreground, scheme === "light" ? 4 : 8))
  put("--dsw-alias-bg-document-preview", raised(scheme === "light" ? 2 : 4))
  put("--dsw-alias-bg-document-selection", alpha(interactive, 40))
  put("--dsw-alias-bg-presentation-stage", "#000000")
  put("--dsw-alias-bg-mask-1", scheme === "light" ? "rgba(0,0,0,.24)" : "rgba(0,0,0,.5)")
  put("--dsw-alias-bg-mask-2", scheme === "light" ? "rgba(0,0,0,.12)" : "rgba(0,0,0,.2)")
  put("--dsw-alias-bg-mask-3", "rgba(0,0,0,.48)")
  put("--dsw-alias-bg-mask-photo", "rgba(0,0,0,.88)")
  put("--dsw-alias-bg-mask-drop", scheme === "light" ? "rgba(255,255,255,.7)" : "rgba(39,39,48,.7)")

  put("--dsw-alias-label-primary", override(variant, "text-strong") ?? foreground)
  put("--dsw-alias-label-secondary", override(variant, "text-base") ?? mix(foreground, surface, 70))
  put("--dsw-alias-label-tertiary", override(variant, "text-weak") ?? mix(foreground, surface, 55))
  put("--dsw-alias-label-caption", override(variant, "text-weaker") ?? mix(foreground, surface, 45))
  put("--dsw-alias-label-dimmed", mix(foreground, surface, 28))
  put("--dsw-alias-label-primary-dimmed", mix(foreground, surface, 88))
  put("--dsw-alias-label-primary-inverted", surface)
  put("--dsw-alias-label-primary-foreground", primaryForeground)
  put("--dsw-alias-label-on-color", "#ffffff")
  put("--dsw-alias-label-primary-bluish", mix(interactive, foreground, 65))
  put("--dsw-alias-menu-icon", mix(foreground, surface, 80))
  // Upstream DSH 0.3.0 declares this duplicated name; 59 consumers use it.
  // Do not "fix" the spelling: the single-name token has no consumers.
  put("--dsw-alias-brand-primary-new-colorprimary-new-color", interactive)
  put("--dsw-alias-label-document-preview", mix(foreground, surface, 72))
  put("--dsw-alias-label-shimmer", alpha(foreground, scheme === "light" ? 30 : 45))
  put("--dsw-alias-label-deep-diving", mix(interactive, foreground, 70))
  put("--dsw-alias-label-deep-diving-shimmer", mix(interactive, surface, 30))

  put("--dsw-alias-border-l1", alpha(foreground, scheme === "light" ? 6 : 8))
  put("--dsw-alias-border-l2", alpha(foreground, scheme === "light" ? 10 : 12))
  put("--dsw-alias-border-l2-darkmode-thin", alpha(foreground, scheme === "light" ? 10 : 6))
  put("--dsw-alias-border-l3", alpha(foreground, scheme === "light" ? 12 : 16))
  put("--dsw-alias-border-l4", alpha(foreground, scheme === "light" ? 16 : 20))
  put("--dsw-alias-border-selected", interactive)
  put("--dsw-alias-border-inverted", alpha(surface, 6))
  put("--dsw-alias-border-inverted2", alpha(surface, 8))

  put("--dsw-alias-brand-primary", foreground)
  put("--dsw-alias-brand-primary-invert", surface)
  put("--dsw-alias-brand-text", foreground)
  put("--dsw-alias-link", interactive)
  put("--dsw-alias-state-business-primary", interactive)
  put("--dsw-alias-state-business-tertiary", alpha(interactive, 12))
  put("--dsw-alias-toast-action", interactive)
  put("--dsw-alias-trajectory-accent", interactive)

  put("--dsw-alias-button-primary-fill", foreground)
  put("--dsw-alias-button-primary-hover", mix(foreground, surface, 84))
  put("--dsw-alias-button-primary-dimmed", raised(scheme === "light" ? 8 : 12))
  put("--dsw-alias-button-info-fill", interactive)
  put("--dsw-alias-button-info-hover", mix(interactive, foreground, 85))
  put("--dsw-alias-button-contrast-fill", mix(foreground, surface, 85))
  put("--dsw-alias-button-elevated-fill", raised(scheme === "light" ? 2 : 5))
  put("--dsw-alias-button-floating-fill", raised(scheme === "light" ? 2 : 5))
  put("--dsw-alias-button-floating-hover", raised(scheme === "light" ? 6 : 9))
  put("--dsw-alias-button-ghost-active-fill", raised(scheme === "light" ? 8 : 12))
  put("--dsw-alias-button-ghost-active-hover", raised(scheme === "light" ? 12 : 16))
  put("--dsw-alias-button-ghost-active-border", mix(foreground, surface, 40))
  put("--dsw-alias-button-tool-bar-fill", "rgba(84,85,87,.5)")
  put("--dsw-alias-button-tool-bar-fill-invisible", "rgba(31,31,31,.36)")
  put("--dsw-alias-button-tool-bar-hover", "rgba(84,85,87,.6)")

  put("--dsw-alias-interactive-bg-hover", alpha(foreground, scheme === "light" ? 6 : 8))
  put("--dsw-alias-interactive-bg-active", alpha(foreground, scheme === "light" ? 10 : 14))
  put("--dsw-alias-interactive-bg-hover-accent", alpha(interactive, scheme === "light" ? 14 : 24))
  put("--dsw-alias-interactive-bg-hover-danger", alpha(seeded.error, scheme === "light" ? 5 : 15))
  put("--dsw-alias-interactive-bg-hover-solid", raised(scheme === "light" ? 6 : 9))

  put("--dsw-alias-state-success-primary", seeded.success)
  put("--dsw-alias-state-success-secondary", colorStep(seeded.success, seeded, scheme, 400))
  put("--dsw-alias-state-success-tertiary", alpha(seeded.success, 12))
  put("--dsw-alias-state-error-primary", seeded.error)
  put("--dsw-alias-state-error-secondary", colorStep(seeded.error, seeded, scheme, 400))
  put("--dsw-alias-state-warn-primary", seeded.warning)
  put("--dsw-alias-state-warn-secondary", colorStep(seeded.warning, seeded, scheme, 400))
  put("--dsw-alias-state-warn-tertiary", alpha(seeded.warning, 12))
  put("--dsw-alias-state-warn-label", colorStep(seeded.warning, seeded, scheme, 600))
  put("--dsw-alias-state-done-primary", accent)
  put("--dsw-alias-state-idle-primary", mix(foreground, surface, 20))

  put("--dsw-alias-card-fill", raised(scheme === "light" ? 2 : 4))
  put("--dsw-alias-card-fill-hover", raised(scheme === "light" ? 5 : 7))
  put("--dsw-alias-card-tile-fill", alpha(surface, 50))
  put("--dsw-alias-chart-messages", interactive)
  put("--dsw-alias-chart-system", mix(foreground, surface, 50))
  put("--dsw-alias-chart-tools", accent)

  put("--dsw-alias-markdown-citation", raised(scheme === "light" ? 6 : 10))
  put("--dsw-alias-markdown-code-block-banner", raised(scheme === "light" ? 4 : 7))
  put("--dsw-alias-markdown-code-block", raised(scheme === "light" ? 4 : 7))
  put("--dsw-alias-markdown-code-segment-selected", surface)
  put("--dsw-alias-markdown-code-segment-unselected", raised(scheme === "light" ? 6 : 9))
  put("--dsw-alias-markdown-inline-code", raised(scheme === "light" ? 5 : 8))
  put("--dsw-alias-markdown-placeholder", raised(scheme === "light" ? 5 : 8))
  put("--dsw-alias-markdown-tag", raised(scheme === "light" ? 7 : 10))

  put("--dsw-alias-scrollbar-bg-l1", raised(scheme === "light" ? 12 : 16))
  put("--dsw-alias-scrollbar-bg-l2", raised(scheme === "light" ? 12 : 16))
  put("--dsw-alias-scrollbar-hover-l1", raised(scheme === "light" ? 20 : 24))
  put("--dsw-alias-scrollbar-hover-l2", raised(scheme === "light" ? 20 : 24))

  put("--dsw-alias-code-diff-added", alpha(diffAdd, scheme === "light" ? 8 : 12))
  put("--dsw-alias-code-diff-deleted", alpha(diffDelete, scheme === "light" ? 8 : 12))
  put("--dsw-alias-file-diff-added-bg", mix(diffAdd, surface, 16))
  put("--dsw-alias-file-diff-added-gutter", mix(diffAdd, surface, 10))
  put("--dsw-alias-file-diff-added-marker", diffAdd)
  put("--dsw-alias-file-diff-deleted-bg", mix(diffDelete, surface, 16))
  put("--dsw-alias-file-diff-deleted-gutter", mix(diffDelete, surface, 10))
  put("--dsw-alias-file-diff-deleted-marker", diffDelete)

  put("--dsw-alias-menu-surface-fill", alpha(raised(scheme === "light" ? 2 : 4), scheme === "light" ? 70 : 64))
  put("--dsw-alias-menu-group-header-fill", alpha(raised(scheme === "light" ? 2 : 4), 94))
  put("--dsw-specific-menu", alpha(raised(scheme === "light" ? 2 : 4), scheme === "light" ? 70 : 64))
  put("--dsw-specific-selector", raised(scheme === "light" ? 5 : 8))
  const sidebarFill = raised(scheme === "light" ? 3 : 5)
  put("--dsw-specific-sidebar-fill", sidebarFill)
  put("--dsw-specific-sidebar-nav-item-active", raised(scheme === "light" ? 8 : 10))
  put("--dsw-specific-sidebar-nav-item-active-accent", alpha(interactive, scheme === "light" ? 14 : 18))
  put("--dsw-specific-sidebar-right-flash", interactive)
  const glassFill = scheme === "light" ? alpha(surface, 55) : alpha(foreground, 15)
  const glassHover = scheme === "light" ? alpha(surface, 30) : alpha(foreground, 20)
  // macOS paints this over native vibrancy. Keep DSH's native 40%/50% alpha:
  // the theme colors the glass, but the desktop remains visible through it.
  const tintBase = scheme === "light" ? mix(interactive, sidebarFill, 3) : sidebarFill
  put("--dsw-specific-sidebar-tint", alpha(tintBase, scheme === "light" ? 40 : 50))
  put("--dsw-specific-sidebar-glass-fill", glassFill)
  put("--dsw-specific-sidebar-glass-hover", glassHover)
  put("--dsw-specific-sidebar-glass-collapsed-fill", scheme === "light" ? "transparent" : glassFill)
  put("--dsw-specific-sidebar-glass-collapsed-hover", glassHover)
  put("--dsw-specific-sidebar-wash-top", alpha(interactive, scheme === "light" ? 8 : 8))
  put("--dsw-specific-sidebar-wash-bottom", alpha(accent, scheme === "light" ? 6 : 7))
  put("--dsw-specific-sidebar-wash-top-clear", "transparent")
  put("--dsw-specific-sidebar-wash-bottom-clear", "transparent")
  put("--dsw-specific-tip", raised(scheme === "light" ? 6 : 9))
  put("--dsw-specific-input-major", raised(scheme === "light" ? 2 : 4))
  put("--dsw-specific-login-input", raised(scheme === "light" ? 4 : 6))
  put("--dsw-specific-bubble", alpha(interactive, scheme === "light" ? 8 : 12))
  put("--dsw-specific-bubble-highlight", alpha(interactive, scheme === "light" ? 18 : 24))
  put("--dsw-specific-guide-hero", raised(scheme === "light" ? 6 : 9))
  put("--dsw-specific-file-upload-track", "rgba(0,0,0,.08)")

  const dark = darkSurface(seeded, scheme)
  const onDark = scheme === "light" ? surface : foreground
  put("--dsw-alias-hovercard-bg", dark)
  put("--dsw-alias-hovercard-label-primary", onDark)
  put("--dsw-alias-hovercard-label-secondary", mix(onDark, dark, 72))
  put("--dsw-alias-hovercard-label-tertiary", mix(onDark, dark, 55))
  put("--dsw-alias-hovercard-state-done", accent)
  put("--dsw-alias-hovercard-state-error", seeded.error)
  put("--dsw-alias-toast-bg", dark)
  put("--dsw-alias-toast-label", onDark)
  put("--dsw-alias-tooltip-bg", dark)
  put("--dsw-alias-tooltip-label", onDark)
  put("--dsw-alias-tooltip-key-bg", mix("#ffffff", dark, 18))

  put("--dsw-alias-illustration-background", raised(scheme === "light" ? 3 : 5))
  put("--dsw-alias-illustration-backing", raised(scheme === "light" ? 8 : 12))
  put("--dsw-alias-illustration-detail", raised(scheme === "light" ? 8 : 12))
  put("--dsw-alias-illustration-inset", raised(scheme === "light" ? 4 : 6))
  put("--dsw-alias-illustration-shadow", raised(scheme === "light" ? 4 : 6))
  put("--dsw-alias-illustration-surface", raised(scheme === "light" ? 6 : 9))

  put("--dsw-alias-appearance-selected-fill", alpha(interactive, scheme === "light" ? 12 : 18))
  put("--dsw-alias-appearance-selected-border", interactive)
  put("--dsw-alias-switch-thumb", scheme === "light" ? "#ffffff" : mix(foreground, surface, 80))
  put("--dsw-alias-turn-trigger-bg", raised(scheme === "light" ? 4 : 7))
  put("--dsw-alias-turn-trigger-bg-hover", alpha(foreground, scheme === "light" ? 6 : 8))
  put("--dsw-alias-json-tree-hover", alpha(foreground, 4))
  put("--dsw-alias-json-tree-icon", mix(foreground, surface, 62))
  put("--dsw-alias-json-tree-keyword", override(variant, "syntax-keyword") ?? mix(interactive, foreground, 70))
  put("--dsw-alias-json-tree-number", override(variant, "syntax-constant") ?? override(variant, "syntax-type") ?? seeded.info)
  put("--dsw-alias-json-tree-property", override(variant, "syntax-property") ?? mix(interactive, foreground, 60))
  put("--dsw-alias-json-tree-punctuation", foreground)
  put("--dsw-alias-json-tree-string", override(variant, "syntax-string") ?? mixedColor(seeded.success, scheme, foreground, surface))

  put("--dsw-focus-ring-color", interactive)
  put("--shiki-foreground", foreground)
  put("--shiki-background", raised(scheme === "light" ? 4 : 7))
  put("--shiki-token-constant", override(variant, "syntax-constant") ?? override(variant, "syntax-type") ?? seeded.info)
  put("--shiki-token-string", override(variant, "syntax-string") ?? mixedColor(seeded.success, scheme, foreground, surface))
  put("--shiki-token-comment", override(variant, "syntax-comment") ?? mix(foreground, surface, 55))
  put("--shiki-token-keyword", override(variant, "syntax-keyword") ?? mix(accent, foreground, 70))
  put("--shiki-token-parameter", override(variant, "syntax-property") ?? mix(seeded.info, foreground, 70))
  put("--shiki-token-function", override(variant, "syntax-primitive") ?? mix(interactive, foreground, 75))
  put("--shiki-token-string-expression", override(variant, "syntax-string") ?? mixedColor(seeded.success, scheme, foreground, surface))
  put("--shiki-token-punctuation", mix(foreground, surface, 72))
  put("--shiki-token-link", interactive)

  // Author overrides win over the derived surface and border values.
  const surfaceBase = override(variant, "surface-base")
  if (surfaceBase !== undefined) put("--dsw-alias-bg-base", surfaceBase)
  const raisedBase = override(variant, "surface-raised-base")
  if (raisedBase !== undefined) put("--dsw-alias-bg-layer-1", raisedBase)
  const borderWeak = override(variant, "border-weak-base")
  if (borderWeak !== undefined) put("--dsw-alias-border-l1", borderWeak)
  const borderWeaker = override(variant, "border-weaker-base")
  if (borderWeaker !== undefined) put("--dsw-alias-border-l2", borderWeaker)
  const diffAddOverride = override(variant, "syntax-diff-add")
  if (diffAddOverride !== undefined) put("--dsw-alias-code-diff-added", diffAddOverride)
  const diffDeleteOverride = override(variant, "syntax-diff-delete")
  if (diffDeleteOverride !== undefined) put("--dsw-alias-code-diff-deleted", diffDeleteOverride)

  const contrastSurface = v2Override(variant, "v2-background-bg-contrast")
  if (contrastSurface !== undefined) {
    put("--dsw-alias-hovercard-bg", contrastSurface)
    put("--dsw-alias-toast-bg", contrastSurface)
    put("--dsw-alias-tooltip-bg", contrastSurface)
  }

  return tokens
}

/** Mix a state color toward the scheme's ink; keeps low-step colors legible. */
function mixedColor(seed: string, scheme: ColorScheme, foreground: string, surface: string): string {
  return scheme === "light" ? mix(seed, foreground, 72) : mix(seed, surface, 82)
}

/** Resolve one family's token pairs; the DSH default has no overrides. */
export function materializeThemeFamily(family: ThemeFamily): ThemeTokenOverrides {
  if (family.source === undefined) return {}
  return materializeOpenCodeTheme(family.source)
}

/** Materialize one vendored OpenCode theme into paired DSH token values. */
export function materializeOpenCodeTheme(theme: OpenCodeThemeFile): ThemeTokenOverrides {
  const light = materializeVariant(theme, "light")
  const dark = materializeVariant(theme, "dark")
  const names = new Set([...Object.keys(light), ...Object.keys(dark)])
  const tokens: ThemeTokenOverrides = {}
  for (const name of names) {
    const lightValue = light[name] ?? dark[name]
    const darkValue = dark[name] ?? light[name]
    if (lightValue === undefined || darkValue === undefined) continue
    tokens[name] = { light: lightValue, dark: darkValue } satisfies ThemeTokenModes
  }
  return Object.freeze(tokens)
}
