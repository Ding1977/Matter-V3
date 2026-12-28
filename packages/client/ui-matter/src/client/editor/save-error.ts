/**
 * Shared save-failure classification for the body editors: a stale revision
 * conflict takes the reload path, other failures keep retry plus reload.
 *
 * A conflict means a save carried a stale `contentRev`: retrying the same
 * write fails again, so the editors pause autosave (`blocked`), make the
 * editor read-only, and only offer reload. Reload discards the unsaved local
 * draft and loads the server's latest content and revision.
 *
 * @module @matter/ui-matter/client/editor/save-error
 */

import type { Translate } from "../locale.ts"

/** How a save failure is shown: conflicts only offer reload. */
export interface SaveError {
  /** Whether the failure reports a stale content revision conflict. */
  readonly kind: "conflict" | "error"
  /** Localized message shown to the user. */
  readonly message: string
  /** Consequence line shown under the message; present for conflicts only. */
  readonly detail?: string
}

/**
 * Whether a save failure reports a stale revision conflict.
 * @param cause - thrown save failure.
 * @returns true for a conflict code or conflict message.
 */
export function isConflictError(cause: unknown): boolean {
  if (typeof cause === "object" && cause !== null) {
    const code = (cause as { readonly code?: unknown }).code
    if (typeof code === "string" && code.endsWith("/conflict")) return true
  }
  const message = cause instanceof Error ? cause.message : String(cause)
  return /\/conflict\b/.test(message)
}

/**
 * Localize one save failure into the error box model.
 * @param cause - thrown save failure.
 * @param t - dictionary lookup.
 * @returns the conflict or generic save-failure model; the conflict model
 *   explains that reloading replaces the unsaved local edits.
 */
export function saveErrorOf(cause: unknown, t: Translate): SaveError {
  if (isConflictError(cause)) {
    return { kind: "conflict", message: t("editorConflictReload"), detail: t("editorConflictDiscard") }
  }
  const detail = cause instanceof Error ? cause.message : String(cause)
  return { kind: "error", message: `${t("editorSaveFailed")}: ${detail}` }
}
