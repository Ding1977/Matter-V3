/**
 * Bottom comment composer for the activity block. Pure props only: the
 * container owns the request id, the source call and the activity refresh; the
 * composer owns text, Enter-to-send (IME-safe), pending state and error text.
 *
 * @module @matter/ui-matter/client/detail/activity/ActivityCommentComposer
 */

import { useRef, useState, type KeyboardEvent, type ReactNode } from "react"
import type { Translate } from "../../locale.ts"
import css from "./activity.module.css"

/**
 * Render the activity comment input.
 * @param props - dictionary, submit callback and optional disabled flag.
 * @returns composer element.
 */
export function ActivityCommentComposer(props: {
  readonly t: Translate
  readonly onSubmit: (md: string) => Promise<void>
  readonly disabled?: boolean
}): ReactNode {
  const { t, onSubmit, disabled = false } = props
  const [value, setValue] = useState("")
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const composing = useRef(false)
  const blocked = disabled || sending

  const submit = async (): Promise<void> => {
    if (blocked) return
    const md = value.trim()
    if (md === "") return
    setSending(true)
    setError(null)
    try {
      await onSubmit(md)
      setValue("")
      setError(null)
    } catch (failure: unknown) {
      const message = failure instanceof Error ? failure.message : String(failure)
      setError(`${t("activityCommentFailed")}: ${message}`)
    } finally {
      setSending(false)
    }
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key !== "Enter" || event.shiftKey) return
    if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    event.preventDefault()
    void submit()
  }

  return (
    <div className={css.composer} data-activity-composer="">
      <textarea
        className={css.composerInput}
        data-activity-composer-input=""
        aria-label={t("activityCommentPlaceholder")}
        placeholder={t("activityCommentPlaceholder")}
        value={value}
        disabled={blocked}
        onChange={(event) => { setValue(event.target.value) }}
        onCompositionStart={() => { composing.current = true }}
        onCompositionEnd={() => { composing.current = false }}
        onKeyDown={onKeyDown}
      />
      <div className={css.composerFooter}>
        <span className={css.composerHint}>{t("activityCommentHint")}</span>
        <button
          type="button"
          className={css.composerSend}
          data-activity-composer-send=""
          disabled={blocked}
          onClick={() => { void submit() }}
        >
          {sending ? t("activityCommentSending") : t("activityCommentSend")}
        </button>
      </div>
      {error === null
        ? null
        : <p className={css.composerError} data-activity-composer-error="" role="alert">{error}</p>}
    </div>
  )
}
