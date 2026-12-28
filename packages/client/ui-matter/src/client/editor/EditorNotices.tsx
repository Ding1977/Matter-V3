/**
 * Shared notice and alert components for the two body editors: a notice bar
 * for an external update while local edits are unsaved, and the save-failure
 * alert (conflict: reload only; other failures: retry and reload).
 *
 * @module @matter/ui-matter/client/editor/EditorNotices
 */

import type { ReactNode } from "react"
import type { Translate } from "../locale.ts"
import type { SaveError } from "./save-error.ts"
import css from "./body-editor.module.css"

/** Props for {@link EditorRemoteUpdateNotice}. */
export interface EditorRemoteUpdateNoticeProps {
  /** Dictionary lookup. */
  readonly t: Translate
  /** Reload the latest content, discarding local edits. */
  readonly onReload: () => void
}

/**
 * Render the notice shown when the edited body changed elsewhere while local
 * edits are unsaved; reload is the only action so the server copy wins.
 * @param props - dictionary and reload callback.
 * @returns the notice bar.
 */
export function EditorRemoteUpdateNotice({ t, onReload }: EditorRemoteUpdateNoticeProps): ReactNode {
  return (
    <div className={css.remoteNotice} role="status" data-editor-remote-update="">
      <span>{t("editorRemoteUpdate")}</span>
      <button type="button" className={css.textBtn} onClick={onReload}>
        {t("editorReload")}
      </button>
    </div>
  )
}

/** Props for {@link EditorErrorAlert}. */
export interface EditorErrorAlertProps {
  /** Save failure model from saveErrorOf. */
  readonly error: SaveError
  /** Dictionary lookup. */
  readonly t: Translate
  /** Retry the failed save; ignored for conflicts (stale content revision). */
  readonly onRetry: () => void
  /** Reload the latest content, discarding local edits. */
  readonly onReload: () => void
}

/**
 * Render the save-failure alert. A conflict states that reloading discards
 * local edits and offers reload only; other failures keep retry plus reload.
 * @param props - failure model, dictionary and actions.
 * @returns the alert box.
 */
export function EditorErrorAlert({ error, t, onRetry, onReload }: EditorErrorAlertProps): ReactNode {
  const conflict = error.kind === "conflict"
  return (
    <div
      className={css.errorBox}
      role="alert"
      data-editor-save-error={error.kind}
    >
      <span className={css.errorBody}>
        <span className={css.errorMessage}>{error.message}</span>
        {error.detail === undefined
          ? null
          : <span className={css.errorDetail} data-editor-error-detail="">{error.detail}</span>}
      </span>
      <span className={css.errorActions}>
        {conflict
          ? null
          : (
            <button type="button" className={css.textBtn} onClick={onRetry}>
              {t("retry")}
            </button>
          )}
        <button type="button" className={css.textBtn} onClick={onReload}>
          {t("editorReload")}
        </button>
      </span>
    </div>
  )
}
