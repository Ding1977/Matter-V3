/**
 * Build this package's browser bundle in the exact shape DSH's browser module
 * loader expects. The shared implementation lives at the repository root.
 */

import { buildClientBundle } from "../../../../scripts/build-client-bundle.mjs"

const report = await buildClientBundle(".")
console.log(
  `build-client: ${report.id} → ${report.outfile} `
  + `(${String(report.bytes)} bytes, ${String(report.stylesheets.length)} stylesheet(s))`,
)
