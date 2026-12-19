/**
 * Inject BlockNote's core/react CSS, the Mantine component CSS and the
 * BN→DSH theme bridge into document.head (idempotent by style tag id).
 */

import { blocknoteCoreCss as coreCss } from "./vendor/core.ts"
import { blocknoteReactCss as reactCss } from "./vendor/react.ts"
import { blocknoteMantineStylesCss } from "./vendor/mantine-blocknote.ts"
import {
  BN_CORE_STYLE_ID,
  BN_ELEMENT_STYLE_ID,
  BN_GEOMETRY_STYLE_ID,
  BN_REACT_STYLE_ID,
  BN_THEME_STYLE_ID,
  blockNoteElementAdaptCss,
  blockNoteGeometryOverrideCss,
  blockNoteThemeBridgeCss,
} from "./mapping/editor-style-text.ts"

/** Inline-page adaptation: no side-menu gutter, borderless surface, natural heading spacing. */
const EDITOR_LOCAL_STYLE_ID = "matter-body-editor-local"
const editorLocalCss = `
:is(#matter-issue-body-editor, [data-matter-body-editor]) .bn-container {
  background: transparent;
}
:is(#matter-issue-body-editor, [data-matter-body-editor]) .bn-editor {
  padding-inline: 12px 0;
  padding-block: 4px;
  min-height: 96px;
}
:is(#matter-issue-body-editor, [data-matter-body-editor]) .bn-block-content[data-content-type="heading"] {
  padding-top: 2px;
}
:is(#matter-issue-body-editor, [data-matter-body-editor]) .bn-side-menu {
  height: 24px;
}
:is(#matter-issue-body-editor, [data-matter-body-editor]) .matter-body-side-menu {
  width: 24px;
}
`

/** Active editor mounts sharing the injected stylesheets. */
let activeInstalls = 0
/** Stylesheet tags created by the current installation. */
let ownedTags: HTMLStyleElement[] = []

/** Stylesheet id/content pairs owned by the editor. */
const SHEETS: readonly (readonly [string, string])[] = [
  [BN_CORE_STYLE_ID, coreCss],
  [BN_REACT_STYLE_ID, reactCss],
  ["blocknote-mantine-components", blocknoteMantineStylesCss],
  [BN_THEME_STYLE_ID, blockNoteThemeBridgeCss],
  [BN_ELEMENT_STYLE_ID, blockNoteElementAdaptCss],
  [BN_GEOMETRY_STYLE_ID, blockNoteGeometryOverrideCss],
  [EDITOR_LOCAL_STYLE_ID, editorLocalCss],
]

/**
 * Install the editor stylesheets for one mounted editor. Tags stay in place
 * while any editor instance remains mounted.
 * @returns idempotent disposer that removes the tags after the last mount releases them.
 */
export function installEditorStyles(): () => void {
  activeInstalls += 1
  if (activeInstalls === 1) {
    ownedTags = []
    for (const [id, css] of SHEETS) {
      if (document.head.querySelector(`style[data-plugin="${id}"]`) !== null) continue
      const tag = document.createElement("style")
      tag.setAttribute("data-plugin", id)
      tag.textContent = css
      document.head.append(tag)
      ownedTags.push(tag)
    }
  }
  let released = false
  return () => {
    if (released) return
    released = true
    activeInstalls -= 1
    if (activeInstalls > 0) return
    for (const tag of ownedTags) tag.remove()
    ownedTags = []
  }
}
