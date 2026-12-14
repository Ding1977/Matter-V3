/**
 * Build this package's browser bundle.
 *
 * The shared implementation lives at the repository root; this wrapper keeps the
 * package script path inside the package (a `../` path in `package.json` scripts is
 * rejected by `verify-package-scripts`).
 */

import { buildClientBundle } from "../../../../scripts/build-client-bundle.mjs"

// The generated Remote artifacts import the pure `remote-info` helper, which is
// not one of the client loader's materialized modules. Bundle that helper (it
// has no runtime imports) while keeping the React runtime external.
const report = await buildClientBundle(".", {
  external: ["react", "react-dom", "react-dom/client"],
})
console.log(
  `build-client: ${report.id} → ${report.outfile} `
  + `(${String(report.bytes)} bytes, ${String(report.stylesheets.length)} stylesheet(s))`,
)
