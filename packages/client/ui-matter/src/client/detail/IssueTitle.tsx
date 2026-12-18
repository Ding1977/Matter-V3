/**
 * Inline issue title: the heading is a button until clicked, then the official
 * Input edits it. Enter or blur saves, Escape cancels, and an empty or
 * unchanged draft closes without a write. A failed save keeps the editor open
 * with its error line.
 *
 * @module @matter/ui-matter/client/detail/IssueTitle
 */

import { useRef, useState, type ReactNode } from "react"
import { Input } from "@deepseek-ai/dsh-client-ui-primitives/client"
import type { Translate } from "../locale.ts"
import css from "./issue-title.module.css"

/** Props the inline title receives. */
export interface IssueTitleProps {
  /** Current title text. */
  readonly value: string
  /** Dictionary lookup. */
  readonly t: Translate
  /** Save one changed title; rejects with a human-readable failure message. */
  readonly onSave: (title: string) => Promise<void>
}

/** Human-readable failure message. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Render the editable title.
 * @param props - current text, dictionary and save callback.
 * @returns the title control.
 */
export function IssueTitle(props: IssueTitleProps): ReactNode {
  const { value, t, onSave } = props
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const skipBlur = useRef(false)

  const close = (): void => {
    setEditing(false)
    setDraft(value)
    setError(null)
  }

  const save = (): void => {
    if (busy) return
    const next = draft.trim()
    if (next === "" || next === value) {
      close()
      return
    }
    setBusy(true)
    setError(null)
    onSave(next).then(() => {
      setBusy(false)
      setEditing(false)
    }).catch((caught: unknown) => {
      setBusy(false)
      setError(messageOf(caught))
    })
  }

  const label = t("editField", { field: t("field_title") })

  return (
    <span className={css.root} data-matter-title="">
      {editing
        ? (
          <form
            className={css.form}
            onSubmit={(event) => {
              event.preventDefault()
              save()
            }}
          >
            <span className={css.inputWrap}>
              <Input
                className={css.titleInput}
                value={draft}
                autoFocus
                disabled={busy}
                aria-label={t("field_title")}
                onChange={(event) => { setDraft(event.currentTarget.value) }}
                onKeyDown={(event) => {
                  if (event.key !== "Escape") return
                  event.preventDefault()
                  skipBlur.current = true
                  close()
                }}
                onBlur={() => {
                  if (skipBlur.current) {
                    skipBlur.current = false
                    return
                  }
                  save()
                }}
              />
            </span>
          </form>
        )
        : (
          <button
            type="button"
            className={css.titleButton}
            aria-label={label}
            title={label}
            onClick={() => {
              if (busy) return
              setDraft(value)
              setError(null)
              setEditing(true)
            }}
          >
            {value}
          </button>
        )}
      {error === null
        ? null
        : <span className={css.error} role="alert">{t("editorSaveFailed")}: {error}</span>}
    </span>
  )
}
