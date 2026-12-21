/**
 * Shared workspace-member picker for single lead and multi-member properties.
 * Reads the workspace member directory through the source and renders a
 * popover with selectable rows; writes go through the caller's save callback
 * under the record's revision check.
 *
 * @module @matter/ui-matter/client/components/PersonPicker
 */

import { useEffect, useState, type ReactNode } from "react"
import type { MatterIssueSource, MemberDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { Popover } from "../views/Popover.tsx"
import css from "../detail/property-editor.module.css"

/** Props of the member picker. */
export interface PersonPickerProps {
  readonly source: MatterIssueSource
  readonly label: string
  readonly trigger: ReactNode
  readonly value: readonly string[]
  readonly multiple?: boolean
  readonly t: Translate
  readonly onReload: () => Promise<void>
  readonly onSave: (memberIds: readonly string[]) => Promise<void>
}

/**
 * Render one single- or multi-member picker. Members load from
 * `source.listMembers`; the trigger carries the current capsule value.
 * @param props - source, label, selected ids, dictionary and save callback.
 * @returns the picker trigger and portaled panel.
 */
export function PersonPicker(props: PersonPickerProps): ReactNode {
  const { source, label, trigger, value, multiple = false, t, onReload, onSave } = props
  const [open, setOpen] = useState(false)
  const [members, setMembers] = useState<readonly MemberDto[]>([])
  const [draft, setDraft] = useState<readonly string[]>(value)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open || source.listMembers === undefined) return
    let alive = true
    source.listMembers().then((entries) => {
      if (alive) setMembers(entries)
    }).catch(() => {
      if (alive) setMembers([])
    })
    return () => { alive = false }
  }, [open, source])

  useEffect(() => {
    if (open) setDraft(value)
  }, [open, value])

  const options = (() => {
    const active = members.filter(member => member.status === "active")
    const known = new Set(active.map(member => member.userId))
    const missing = value.filter(id => !known.has(id))
    return [
      ...active.map(member => ({ id: member.userId, label: member.name === "" ? member.userId : member.name })),
      ...missing.map(id => ({ id, label: id })),
    ]
  })()

  const run = (ids: readonly string[]): void => {
    if (busy) return
    setBusy(true)
    setError(null)
    onSave(ids).then(() => {
      setBusy(false)
      setOpen(false)
    }).catch((caught: unknown) => {
      setBusy(false)
      setError(caught instanceof Error ? caught.message : String(caught))
    })
  }

  const reload = (): void => {
    if (busy) return
    setBusy(true)
    setError(null)
    onReload().then(() => {
      setBusy(false)
    }).catch((caught: unknown) => {
      setBusy(false)
      setError(caught instanceof Error ? caught.message : String(caught))
    })
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (busy) return
        setOpen(next)
        if (!next) setError(null)
      }}
      label={label}
      width={236}
      align="start"
      trigger={(toggle) => (
        <button
          type="button"
          className={css.trigger}
          disabled={busy}
          aria-label={t("editField", { field: label })}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => {
            if (!busy) {
              setError(null)
              toggle()
            }
          }}
        >
          {trigger}
        </button>
      )}
    >
      <div className={css.menu} role="dialog" aria-label={label}>
        {options.length === 0
          ? <p className={css.error}>{t("noOptionsMatch")}</p>
          : options.map(option => {
            const selected = multiple ? draft.includes(option.id) : value.includes(option.id)
            return (
              <button
                key={option.id}
                type="button"
                role={multiple ? "menuitemcheckbox" : "menuitemradio"}
                aria-checked={selected}
                className={`${css.option}${selected ? ` ${css.optionSelected}` : ""}`}
                disabled={busy}
                onClick={() => {
                  if (multiple) {
                    setDraft(current => current.includes(option.id) ? current.filter(id => id !== option.id) : [...current, option.id])
                  } else {
                    run([option.id])
                  }
                }}
              >
                <span>{option.label}</span>
                {selected ? <span className={css.optionIcon} aria-hidden="true">✓</span> : null}
              </button>
            )
          })}
        {multiple
          ? (
            <div className={css.actions}>
              <button type="button" className={css.secondaryBtn} disabled={busy} onClick={() => { setOpen(false); setError(null) }}>{t("cancel")}</button>
              <button type="button" className={css.primaryBtn} disabled={busy} onClick={() => { run(draft) }}>{t("save")}</button>
            </div>
          )
          : null}
        {error === null
          ? null
          : (
            <div className={css.error} role="alert">
              <span>{error}</span>
              <button type="button" className={css.reloadBtn} disabled={busy} onClick={reload}>{t("editorReload")}</button>
            </div>
          )}
      </div>
    </Popover>
  )
}
