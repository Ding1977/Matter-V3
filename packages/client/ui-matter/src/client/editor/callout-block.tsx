/**
 * BlockNote block spec for the Matter callout block. BlockNote 0.57 ships no
 * callout block, so this spec adds one with an inline editable body and a
 * `tone` prop (`info` | `warn` | `success` | `error`; omitted means default
 * `info` visually and stays omitted on read-back). The renderer draws a
 * tone-styled card with an always-visible tone picker; the host
 * `callout { inline, tone? }` mapping lives in `mapping/blocks.ts` and
 * `host-bridge.ts`.
 *
 * @module @matter/ui-matter/client/editor/callout-block
 */

import { createReactBlockSpec, type ReactCustomBlockRenderProps } from "@blocknote/react"
import { CircleCheck, CircleX, Info, TriangleAlert } from "lucide-react"
import type { ReactElement, ReactNode } from "react"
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
function toneIcon(tone: CalloutTone): ReactElement {
  switch (tone) {
    case "info": return <Info size={16} strokeWidth={1.6} aria-hidden="true" />
    case "warn": return <TriangleAlert size={16} strokeWidth={1.6} aria-hidden="true" />
    case "success": return <CircleCheck size={16} strokeWidth={1.6} aria-hidden="true" />
    case "error": return <CircleX size={16} strokeWidth={1.6} aria-hidden="true" />
  }
}

/** Render one callout block: tone card, inline content and tone picker. */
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
        ? (
          <span className={css.picker} contentEditable={false} role="group" aria-label={labels.toneLabel}>
            {CALLOUT_TONES.map((entry) => (
              <button
                key={entry}
                type="button"
                className={css.toneButton}
                aria-label={labels.tones[entry]}
                title={labels.tones[entry]}
                aria-pressed={tone === entry}
                onMouseDown={(event) => { event.preventDefault() }}
                onClick={() => { pickTone(entry) }}
              >
                {toneIcon(entry)}
              </button>
            ))}
          </span>
        )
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
