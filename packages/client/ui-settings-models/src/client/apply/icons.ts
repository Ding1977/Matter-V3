/**
 * Section-local 16px product icons drawn with the DSH one-pixel stroke.
 * Paths mirror the shared product artwork so the buttons match the rest of the
 * settings UI without pulling a second copy of the icon module into the bundle.
 *
 * @module @matter/ui-settings-models/client/apply/icons
 */

import { createElement as h, type ReactNode } from "react"

/** Common 16×16 outline frame. */
function icon(paths: ReactNode): ReactNode {
  return h("svg", {
    width: 16,
    height: 16,
    viewBox: "0 0 16 16",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1,
    "aria-hidden": "true",
  }, paths)
}

/** Chevron-down glyph for accordion headers. */
export function ChevronIcon(): ReactNode {
  return icon([
    h("path", { key: "chevron", d: "M3.5 6L8 10.5L12.5 6" }),
  ])
}

/** Refresh/sync glyph: circular arrow. */
export function RefreshIcon(): ReactNode {
  return icon([
    h("path", {
      key: "arc",
      d: "M14.5001 8C14.5 9.28552 14.1188 10.5422 13.4045 11.611C12.6903 12.6799 11.6752 13.5129 10.4875 14.0049C9.29982 14.4968 7.99295 14.6255 6.73212 14.3747C5.4713 14.124 4.31314 13.505 3.4041 12.596C2.49514 11.687 1.87614 10.5288 1.62537 9.26798C1.37459 8.00716 1.50331 6.70028 1.99525 5.51261C2.48719 4.32494 3.32025 3.30981 4.3891 2.59557C5.45795 1.88134 6.71458 1.50008 8.0001 1.5C9.9001 1.5 11.7001 2.3 13.0001 3.6L14.5001 5.1",
    }),
    h("path", { key: "head", d: "M14.4999 1.5V5.1H10.8999" }),
  ])
}
