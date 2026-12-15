/**
 * Compact floating formatting toolbar for narrow right-sidebar widths.
 * Keeps the core inline marks and link control; block types live in the slash
 * menu and headings can be switched there.
 *
 * @module @matter/ui-matter/client/editor/CompactFormattingToolbar
 */

import { BasicTextStyleButton, ColorStyleButton, CreateLinkButton, FormattingToolbar } from "@blocknote/react"
import type { ReactElement } from "react"

/** Render the compact selection toolbar. */
export function CompactFormattingToolbar(): ReactElement {
  return (
    <FormattingToolbar>
      <BasicTextStyleButton basicTextStyle="bold" />
      <BasicTextStyleButton basicTextStyle="italic" />
      <BasicTextStyleButton basicTextStyle="underline" />
      <BasicTextStyleButton basicTextStyle="strike" />
      <BasicTextStyleButton basicTextStyle="code" />
      <ColorStyleButton />
      <CreateLinkButton />
    </FormattingToolbar>
  )
}
