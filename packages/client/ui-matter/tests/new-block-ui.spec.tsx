// @vitest-environment jsdom
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { blockNoteElementAdaptCss } from "../src/client/editor/mapping/editor-style-text.ts"
import { zh, en } from "../src/client/locale.ts"
import { installDomShims } from "./dom-env.ts"

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  installDomShims()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
})

const editorCss = (): string => {
  const file = join(import.meta.dirname, "..", "src", "client", "editor")
  return [
    readFileSync(join(file, "reference-block.module.css"), "utf8"),
    readFileSync(join(file, "callout.module.css"), "utf8"),
    readFileSync(join(file, "readonly-blocks.module.css"), "utf8"),
  ].join("\n")
}

describe("new block UI (P0–P2 + F3/F4/F5)", () => {
  it("styles reference chips as compact inline chips without hardcoded colors", () => {
    const css = editorCss()
    const chip = css.slice(css.indexOf(".chip {"), css.indexOf(".chip:disabled"))
    expect(chip).toContain("display: inline-flex")
    expect(chip).toContain("gap: 4px")
    expect(chip).toContain("height: 24px")
    expect(chip).toContain("padding: 1px 8px")
    expect(chip).toContain("border-radius: var(--dsw-radius-xs)")
    expect(chip).toContain("background: var(--dsw-alias-bg-layer-2)")
    expect(chip).toContain("color: var(--dsw-alias-label-primary)")
    expect(chip).toContain("font-size: var(--dsw-font-markdown-base-font-size)")
    // ADAPT_20 removes the full-width card frame and sizes the block content to its chip.
    expect(blockNoteElementAdaptCss).toContain("width: fit-content")
    expect(blockNoteElementAdaptCss).toContain("background: transparent")
    const adapt20 = blockNoteElementAdaptCss.slice(blockNoteElementAdaptCss.indexOf("const ADAPT_20") >= 0 ? 0 : blockNoteElementAdaptCss.indexOf('data-content-type="issueRef"]'))
    expect(adapt20).not.toContain("border: var(--dsh-hairline-width")
    // No hard-coded color literals in the new block styles.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,6}\b/)
    expect(css).not.toMatch(/rgb\(/)
  })

  it("styles callout body at prose size and keeps the tone picker out of the resting layout", () => {
    const css = editorCss()
    const calloutCss = css.slice(css.indexOf("/* Editable callout block"), css.indexOf("/* Inline")) || css
    expect(calloutCss).toContain("opacity: 0")
    expect(calloutCss).toContain(".callout:hover .pickerWrap")
    expect(calloutCss).toContain(".callout:focus-within .pickerWrap")
    expect(calloutCss).toContain(".callout:has(.ProseMirror-selectednode) .pickerWrap")
    expect(calloutCss).toContain("position: absolute")
    // ADAPT_18 uses the prose font size token instead of the small size.
    const adapt18 = blockNoteElementAdaptCss.slice(
      blockNoteElementAdaptCss.indexOf('data-content-type="callout"] > div'),
      blockNoteElementAdaptCss.indexOf(".bn-toggle-frame"),
    )
    expect(adapt18).toContain("font-size: var(--dsw-font-markdown-base-font-size)")
    expect(adapt18).not.toContain("font-size: var(--dsw-font-markdown-small-font-size)")
  })

  it("gives tables prose-size text, a layer-2 header, row hover and content-adaptive columns in ADAPT_17", () => {
    const adapt17 = blockNoteElementAdaptCss.slice(
      blockNoteElementAdaptCss.indexOf('data-content-type="table"] table'),
      blockNoteElementAdaptCss.indexOf('data-content-type="callout"] > div'),
    )
    expect(adapt17).toContain("table-layout: auto")
    expect(adapt17).toContain("min-width: 0 !important")
    expect(adapt17).toContain("--default-cell-min-width: 96px !important")
    expect(adapt17).toContain("padding: 6px 10px")
    expect(adapt17).toContain("font-size: var(--dsw-font-markdown-base-font-size)")
    expect(adapt17).toContain("background: var(--dsw-alias-bg-layer-2)")
    expect(adapt17).toContain("font-weight: 500")
    expect(adapt17).toContain("var(--dsw-alias-interactive-bg-hover)")
  })

  it("keeps zh and en locale keys paired for the new block copy", () => {
    const keys = [
      "referencePreviewLabel",
      "referencePreviewHideLabel",
      "referencePreviewOffSuffix",
      "referenceIssueEmpty",
      "referenceDocEmpty",
      "referenceIssueTooltip",
      "referenceDocTooltip",
      "toggleExpand",
      "toggleCollapse",
      "toggleChildCount",
      "plainTextOnlyHint",
    ]
    for (const key of keys) {
      expect(zh[key], `zh ${key}`).toBeTruthy()
      expect(en[key], `en ${key}`).toBeTruthy()
    }
    expect(zh.toggleChildCount).toBe("{count} 项")
    expect(zh.referencePreviewOffSuffix).toBe("（预览关闭）")
  })
})
