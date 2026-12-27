/**
 * Localized editor copy for blocks whose rows the editor owns (callout, toggle).
 * The strings live in `../locale.ts` beside the rest of the Matter copy; this
 * helper picks the zh/en dictionary from the live editor's dictionary locale so
 * the callout renderer, slash menu and toolbar share one source (and the toggle
 * slash row/toolbar share theirs).
 *
 * @module @matter/ui-matter/client/editor/editor-labels
 */

import type { CalloutTone } from "./contract/blocks.ts"
import { en, zh } from "../locale.ts"

/** Toggle copy read by the editor surface (slash row override and toolbar). */
export interface ToggleLabels {
  /** Slash menu row / toolbar label. */
  readonly title: string
  /** Slash menu row subtext. */
  readonly subtext: string
  /** Extra search terms split on whitespace. */
  readonly aliases: readonly string[]
}

/** Callout copy read by the editor surface. */
export interface CalloutLabels {
  /** Slash menu row title. */
  readonly title: string
  /** Slash menu row subtext. */
  readonly subtext: string
  /** Extra search terms split on whitespace. */
  readonly aliases: readonly string[]
  /** Accessible name for the tone picker group. */
  readonly toneLabel: string
  /** Visible/accessible label per tone. */
  readonly tones: Readonly<Record<CalloutTone, string>>
}

/** Read one copy key from a Matter locale dictionary. */
function pick(dictionary: Readonly<Record<string, string>>, key: string): string {
  return dictionary[key] ?? en[key] ?? ""
}

/** Split the whitespace-separated alias string into search terms. */
function splitAliases(value: string): readonly string[] {
  return value.split(/\s+/).filter((term) => term !== "")
}

/**
 * Pick the Matter copy dictionary matching an editor's BlockNote locale.
 * @param editor - BlockNote editor instance (or any object carrying `dictionary`).
 * @returns the zh or en Matter dictionary.
 */
function sourceOf(editor: unknown): Readonly<Record<string, string>> {
  const dictionary = (editor as { readonly dictionary?: { readonly locale?: unknown } } | undefined)?.dictionary
  return dictionary?.locale === "zh" ? zh : en
}

/**
 * Resolve the callout copy for an editor's dictionary locale.
 * @param editor - BlockNote editor instance (or any object carrying `dictionary`).
 * @returns localized callout copy.
 */
export function calloutLabelsOf(editor: unknown): CalloutLabels {
  const source = sourceOf(editor)
  return {
    title: pick(source, "calloutTitle"),
    subtext: pick(source, "calloutSubtext"),
    aliases: splitAliases(pick(source, "calloutAliases")),
    toneLabel: pick(source, "calloutToneLabel"),
    tones: {
      info: pick(source, "calloutToneInfo"),
      warn: pick(source, "calloutToneWarn"),
      success: pick(source, "calloutToneSuccess"),
      error: pick(source, "calloutToneError"),
    },
  }
}

/**
 * Resolve the toggle copy for an editor's dictionary locale.
 * @param editor - BlockNote editor instance (or any object carrying `dictionary`).
 * @returns localized toggle copy.
 */
export function toggleLabelsOf(editor: unknown): ToggleLabels {
  const source = sourceOf(editor)
  return {
    title: pick(source, "toggleTitle"),
    subtext: pick(source, "toggleSubtext"),
    aliases: splitAliases(pick(source, "toggleAliases")),
  }
}
