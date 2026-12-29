/**
 * BlockNote block spec for the Matter callout block. BlockNote 0.57 ships no
 * callout block, so this spec adds one with an inline editable body and a
 * `tone` prop (`info` | `warn` | `success` | `error`; omitted means default
 * `info` visually and stays omitted on read-back). The renderer draws a
 * tone-styled card whose body uses the prose size; the tone picker is no longer
 * a permanent 4-button row on the right: it is a small current-tone trigger
 * that only shows while the block is hovered, focused or selected, and opens
 * a popover with the four tone choices. The host `callout { inline, tone? }`
 * mapping lives in `mapping/blocks.ts` and `host-bridge.ts`.
 *
 * @module @matter/ui-matter/client/editor/callout-block
 */

import { createReactBlockSpec, type ReactCustomBlockRenderProps } from "@blocknote/react"
import { CircleCheck, CircleX, Info, TriangleAlert } from "lucide-react"
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from "react"
import type { CalloutTone } from "./contract/blocks.ts"
import { CALLOUT_TONES, isCalloutTone } from "./contract/blocks.ts"
import { calloutLabelsOf } from "./editor-labels.ts"
import css from "./callout.module.css"

/**
 * BlockNote block config for the callout block. `tone` defaults to `undefined`
 * so an omitted host tone stays omitted on read-back (`info` is the visual
 * fallback only); an explicit tone value round-trips as stored.
 */
export const calloutBlockConfig = {
  type: "callout" as const,
  content: "inline" as const,
  propSchema: {
    tone: {
      default: undefined,
      type: "string" as const,
      values: CALLOUT_TONES,
    },
  },
}

/** Tone icon node. */
export function toneIcon(tone: CalloutTone, size = 16): ReactElement {
  switch (tone) {
    case "info": return <Info size={size} strokeWidth={1.6} aria-hidden="true" />
    case "warn": return <TriangleAlert size={size} strokeWidth={1.6} aria-hidden="true" />
    case "success": return <CircleCheck size={size} strokeWidth={1.6} aria-hidden="true" />
    case "error": return <CircleX size={size} strokeWidth={1.6} aria-hidden="true" />
  }
}

/** Tone picker: a current-tone trigger plus a popover with the four choices. */
function TonePicker(props: {
  readonly tone: CalloutTone
  readonly labels: ReturnType<typeof calloutLabelsOf>
  readonly onPick: (tone: CalloutTone) => void
}): ReactNode {
  const { tone, labels, onPick } = props
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (target instanceof Node && rootRef.current?.contains(target) === true) return
      setOpen(false)
    }
    document.addEventListener("pointerdown", onPointerDown, true)
    return () => { document.removeEventListener("pointerdown", onPointerDown, true) }
  }, [open])
  return (
    <span ref={rootRef} className={css.pickerWrap} contentEditable={false}>
      <button
        type="button"
        className={css.toneTrigger}
        data-callout-tone-trigger=""
        aria-label={`${labels.toneLabel}: ${labels.tones[tone]}`}
        title={`${labels.toneLabel}: ${labels.tones[tone]}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onMouseDown={(event) => { event.preventDefault() }}
        onClick={() => { setOpen((value) => !value) }}
      >
        {toneIcon(tone, 14)}
      </button>
      {open
        ? (
          <span
            className={css.toneMenu}
            role="group"
            aria-label={labels.toneLabel}
            data-callout-tone-menu=""
            onMouseDown={(event) => { event.preventDefault() }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault()
                event.stopPropagation()
                setOpen(false)
              }
            }}
          >
            {CALLOUT_TONES.map((entry) => (
              <button
                key={entry}
                type="button"
                className={css.toneButton}
                aria-label={labels.tones[entry]}
                title={labels.tones[entry]}
                aria-pressed={tone === entry}
                onMouseDown={(event) => { event.preventDefault() }}
                onClick={() => {
                  onPick(entry)
                  setOpen(false)
                }}
              >
                {toneIcon(entry)}
              </button>
            ))}
          </span>
        )
        : null}
    </span>
  )
}

/** Render one callout block: tone card, inline content and hover/selected tone picker. */
function CalloutRender({ block, editor, contentRef }: ReactCustomBlockRenderProps<typeof calloutBlockConfig>): ReactNode {
  // `block.props.tone` is typed as the enum but is `undefined` when the host
  // omitted the tone (the prop default is undefined), so narrow at runtime.
  const tone: CalloutTone = isCalloutTone(block.props.tone) ? block.props.tone : "info"
  const labels = calloutLabelsOf(editor)
  const pickTone = (next: CalloutTone): void => {
    editor.updateBlock(block.id, { props: { tone: next } })
  }
  return (
    <div className={css.callout} data-tone={tone}>
      <span className={css.leading} contentEditable={false} aria-hidden="true">{toneIcon(tone)}</span>
      <div className={css.content}>
        <div ref={contentRef} />
      </div>
      {editor.isEditable
        ? <TonePicker tone={tone} labels={labels} onPick={pickTone} />
        : null}
    </div>
  )
}

/**
 * Callout block spec factory consumed by the body schema: calling it returns
 * the `BlockSpec` registered under the `callout` key.
 */
export const createCalloutBlockSpec = createReactBlockSpec(calloutBlockConfig, {
  render: CalloutRender,
})
