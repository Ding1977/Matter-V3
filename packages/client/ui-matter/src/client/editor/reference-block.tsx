/**
 * BlockNote block specs for the Matter reference blocks (`issueRef` and
 * `docRef`). BlockNote 0.57 ships neither block, so both are custom specs
 * sharing one config factory: `content: "none"` (the host blocks carry no inline
 * body), props `ref` (default `""`, host requires a non-empty ref on write) and
 * `preview` (default `undefined` so an omitted host preview stays omitted on
 * read-back; explicit `true`/`false` round-trips as stored). The card shows the
 * localized block label, a plain-text ref input (committed on blur/Enter) and a
 * preview toggle; no reference resolution or network request happens inside
 * the block in this round. `ref: ""` is an editorial draft placeholder only:
 * `host-bridge.ts` drops unfilled reference blocks when writing host blocks, so
 * the host's `ref: string(min1)` validation is never violated. While the ref is
 * empty the card marks the input `aria-invalid` and shows a visible hint that
 * the draft will not be saved; the editor reports the dropped count on save.
 *
 * @module @matter/ui-matter/client/editor/reference-block
 */

import { createReactBlockSpec } from "@blocknote/react"
import { FileText, Ticket } from "lucide-react"
import { useEffect, useState, type ReactNode } from "react"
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

/** Props for {@link ReferenceCard}. */
interface ReferenceCardProps {
  /** Reference block kind (controls the icon). */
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

/** Localized copy shape read by the reference card. */
type ReferenceLabels = ReturnType<typeof referenceLabelsOf>

/**
 * Render one reference card: kind label, ref input and preview toggle.
 * The local draft stays in sync with the editor prop, and commits on blur or
 * Enter (not per keystroke) so typing never fights the BlockNote transaction.
 */
function ReferenceCard(props: ReferenceCardProps): ReactNode {
  const { kind, refValue, preview, editable, labels, onCommit } = props
  const [draft, setDraft] = useState(refValue)
  useEffect(() => {
    setDraft(refValue)
  }, [refValue])
  const commit = (): void => {
    if (draft !== refValue) onCommit({ ref: draft })
  }
  const previewOn = preview !== false
  const unfilled = refValue === ""
  const togglePreview = (): void => {
    // Omitted and explicit `true` both render as on; a click writes an explicit
    // boolean, so `undefined -> false` and `true -> false` / `false -> true`.
    onCommit({ preview: preview === false })
  }
  return (
    <div
      className={css.card}
      data-kind={kind}
      data-preview={preview === undefined ? "default" : preview ? "on" : "off"}
      data-empty={unfilled ? "true" : undefined}
      contentEditable={false}
    >
      <span className={css.leading} aria-hidden="true">
        {kind === "issueRef"
          ? <Ticket size={16} strokeWidth={1.6} aria-hidden="true" />
          : <FileText size={16} strokeWidth={1.6} aria-hidden="true" />}
      </span>
      <span className={css.kindLabel}>{labels.title}</span>
      <input
        className={css.input}
        type="text"
        value={draft}
        placeholder={labels.placeholder}
        aria-label={labels.refLabel}
        aria-invalid={editable && unfilled ? true : undefined}
        disabled={!editable}
        onChange={(event) => { setDraft(event.target.value) }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault()
            commit()
          }
        }}
      />
      {editable && unfilled
        ? <span className={css.emptyHint} role="note" data-reference-empty-hint="">{labels.emptyHint}</span>
        : null}
      {editable
        ? (
          <button
            type="button"
            className={css.previewButton}
            aria-pressed={previewOn}
            aria-label={labels.previewLabel}
            title={labels.previewLabel}
            onMouseDown={(event) => { event.preventDefault() }}
            onClick={togglePreview}
          >
            {labels.previewLabel}
          </button>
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
      <ReferenceCard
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
