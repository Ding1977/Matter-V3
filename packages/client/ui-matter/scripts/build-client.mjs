/**
 * Build this package's browser bundle.
 *
 * The shared implementation lives at the repository root; this wrapper keeps the
 * package script path inside the package (a `../` path in `package.json` scripts is
 * rejected by `verify-package-scripts`).
 */

import { buildClientBundle } from "../../../../scripts/build-client-bundle.mjs"

const report = await buildClientBundle(".")
console.log(
  `build-client: ${report.id} → ${report.outfile} `
  + `(${String(report.bytes)} bytes, ${String(report.stylesheets.length)} stylesheet(s))`,
)
