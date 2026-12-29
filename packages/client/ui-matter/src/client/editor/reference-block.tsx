/**
 * BlockNote block specs for the Matter reference blocks (`issueRef` and
 * `docRef`). BlockNote 0.57 ships neither block, so both are custom specs
 * sharing one config factory: `content: "none"` (the host blocks carry no inline
 * body), props `ref` (default `""`, host requires a non-empty ref on write) and
 * `preview` (default `undefined` so an omitted host preview stays omitted on
 * read-back; explicit `true`/`false` round-trips as stored).
 *
 * The block is still a block in the document (host schema and mapping stay
 * unchanged), but it renders as a compact inline chip (`[icon] REF`) sized to
 * its content instead of a full-width card: no kind badge, no permanent input,
 * no permanent preview button and no red error frame. Clicking the chip opens a
 * small popover with the ref input (Enter/blur commits, Escape cancels) and
 * the preview toggle; the popover lives inside the block DOM so it needs no
 * portal and cannot fight BlockNote's transactions. An unfilled draft renders
 * a dashed placeholder chip that stays editable and reports `aria-invalid`;
 * `host-bridge.ts` drops unfilled references on save and the editor shows the
 * dropped count. `preview` has no reference resolution in this round: its
 * state is visible on the chip (`data-preview="off"` hide the preview dot;
 * hover tooltip notes the preview is off) and in the popover toggle copy.
 *
 * @module @matter/ui-matter/client/editor/reference-block
 */

import { createReactBlockSpec } from "@blocknote/react"
import { FileText, Ticket } from "lucide-react"
import { useEffect, useRef, useState, type ReactNode } from "react"
import type { ReferenceKind } from "./contract/blocks.ts"
import { referenceLabelsOf } from "./editor-labels.ts"
import css from "./reference-block.module.css"

/**
 * Props shared by both reference blocks: `ref` defaults to `""` (empty draft
 * placeholder), `preview` defaults to `undefined` so the host's omission
 * semantics survive editing and read-back.
 */
export const referenceBlockPropSchema = {
  ref: { default: "", type: "string" as const },
  preview: { default: undefined, type: "boolean" as const },
}

/** BlockNote config for the `issueRef` block (schema type name matches the host type). */
export const issueRefBlockConfig = {
  type: "issueRef" as const,
  content: "none" as const,
  propSchema: referenceBlockPropSchema,
}

/** BlockNote config for the `docRef` block (schema type name matches the host type). */
export const docRefBlockConfig = {
  type: "docRef" as const,
  content: "none" as const,
  propSchema: referenceBlockPropSchema,
}

/** Props for {@link ReferenceChip}. */
interface ReferenceChipProps {
  /** Reference block kind (controls the icon and placeholder). */
  readonly kind: ReferenceKind
  /** Current `ref` prop value from the editor block. */
  readonly refValue: string
  /** Current `preview` prop value (`undefined` when omitted). */
  readonly preview: boolean | undefined
  /** Whether the editor accepts input. */
  readonly editable: boolean
  /** Localized copy for this reference kind. */
  readonly labels: ReferenceLabels
  /** Write changed props back to the BlockNote block. */
  readonly onCommit: (props: { readonly ref?: string; readonly preview?: boolean }) => void
}

/** Localized copy shape read by the reference chip. */
type ReferenceLabels = ReturnType<typeof referenceLabelsOf>

/** Kind icon at chip size. */
function chipIcon(kind: ReferenceKind): ReactNode {
  return kind === "issueRef"
    ? <Ticket size={14} strokeWidth={1.6} aria-hidden="true" />
    : <FileText size={14} strokeWidth={1.6} aria-hidden="true" />
}

/**
 * Render one reference chip plus, when opened, its inline popover editor.
 * The local draft stays in sync with the editor prop and commits on blur or
 * Enter (not per keystroke) so typing never fights the BlockNote transaction.
 */
function ReferenceChip(props: ReferenceChipProps): ReactNode {
  const { kind, refValue, preview, editable, labels, onCommit } = props
  const [draft, setDraft] = useState(refValue)
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    setDraft(refValue)
  }, [refValue])
  useEffect(() => {
    if (!open) return
    inputRef.current?.focus({ preventScroll: true })
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (target instanceof Node && rootRef.current?.contains(target) === true) return
      setOpen(false)
      if (draft !== refValue) onCommit({ ref: draft })
    }
    document.addEventListener("pointerdown", onPointerDown, true)
    return () => { document.removeEventListener("pointerdown", onPointerDown, true) }
  }, [open, draft, refValue, onCommit])
  const commit = (): void => {
    if (draft !== refValue) onCommit({ ref: draft })
  }
  const close = (): void => {
    commit()
    setOpen(false)
  }
  const previewOn = preview !== false
  const unfilled = refValue === ""
  const previewLabel = previewOn ? labels.previewHideLabel : labels.previewLabel
  const tooltip = unfilled
    ? labels.emptyText
    : `${labels.tooltip} ${refValue}${previewOn ? "" : labels.previewOffSuffix}`
  const togglePreview = (): void => {
    // Omitted and explicit `true` both render as on; a click writes an explicit
    // boolean, so `undefined -> false` and `true -> false` / `false -> true`.
    onCommit({ preview: preview === false })
  }
  return (
    <div
      ref={rootRef}
      className={css.chipWrap}
      data-kind={kind}
      data-preview={preview === undefined ? "default" : preview ? "on" : "off"}
      data-empty={unfilled ? "true" : undefined}
      contentEditable={false}
    >
      <button
        type="button"
        className={css.chip}
        data-reference-chip=""
        title={tooltip}
        aria-label={unfilled ? labels.emptyText : `${labels.tooltip} ${refValue}`}
        aria-invalid={unfilled ? true : undefined}
        aria-expanded={open}
        disabled={!editable}
        onMouseDown={(event) => { event.preventDefault() }}
        onClick={() => { setOpen((value) => !value) }}
      >
        <span className={css.chipIcon} aria-hidden="true">{chipIcon(kind)}</span>
        {unfilled
          ? <span className={css.chipPlaceholder}>{labels.emptyText}</span>
          : <span className={css.chipRef}>{refValue}</span>}
        {preview !== false
          ? null
          : <span className={css.chipPreviewOff} aria-hidden="true">·</span>}
      </button>
      {open && editable
        ? (
          <div
            className={css.popover}
            role="dialog"
            aria-label={labels.title}
            data-reference-popover=""
            onMouseDown={(event) => { event.preventDefault() }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault()
                event.stopPropagation()
                setDraft(refValue)
                setOpen(false)
              }
            }}
          >
            <input
              ref={inputRef}
              className={css.input}
              type="text"
              value={draft}
              placeholder={labels.placeholder}
              aria-label={labels.refLabel}
              aria-invalid={unfilled ? true : undefined}
              onChange={(event) => { setDraft(event.target.value) }}
              onBlur={close}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault()
                  close()
                }
              }}
            />
            {unfilled
              ? <span className={css.emptyHint} role="note" data-reference-empty-hint="">{labels.emptyHint}</span>
              : null}
            <button
              type="button"
              className={css.previewButton}
              aria-pressed={previewOn}
              aria-label={previewLabel}
              title={previewLabel}
              onMouseDown={(event) => { event.preventDefault() }}
              onClick={togglePreview}
            >
              {previewLabel}
            </button>
          </div>
        )
        : null}
    </div>
  )
}

/** Narrow a runtime prop value to a string (the prop default guarantees a string when absent). */
function propText(value: unknown): string {
  return typeof value === "string" ? value : ""
}

/** Narrow a runtime prop value to `boolean | undefined`. */
function propFlag(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined
}

/**
 * Build the block spec for one reference kind. Both kinds share the renderer
 * and prop schema; only the schema type name and icon/label differ.
 * @param kind - `"issueRef"` or `"docRef"`.
 * @returns the BlockSpec registered under the kind's type name.
 */
export function createReferenceBlockSpec(kind: ReferenceKind) {
  const config = kind === "issueRef" ? issueRefBlockConfig : docRefBlockConfig
  return createReactBlockSpec(config, {
    render: ({ block, editor }) => (
      <ReferenceChip
        kind={kind}
        refValue={propText(block.props.ref)}
        preview={propFlag(block.props.preview)}
        editable={editor.isEditable}
        labels={referenceLabelsOf(editor, kind)}
        onCommit={(patch) => {
          editor.updateBlock(block.id, { props: patch } as never)
        }}
      />
    ),
  })
}

/** Block spec for the `issueRef` block. */
export const createIssueRefBlockSpec = createReferenceBlockSpec("issueRef")

/** Block spec for the `docRef` block. */
export const createDocRefBlockSpec = createReferenceBlockSpec("docRef")
