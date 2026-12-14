/**
 * Build this package's browser bundle.
 *
 * The shared implementation lives at the repository root; this wrapper keeps the
 * package script path inside the package (a `../` path in `package.json` scripts is
 * rejected by `verify-package-scripts`).
 */

import { buildClientBundle } from "../../../../scripts/build-client-bundle.mjs"

// The generated matterIssues Remote imports `@deepseek-ai/dsh-typert-protocol/remote-info`,
// which the browser module loader does not provide; inline every dependency but React
// (the same shape ui-llm uses for its generated Remote).
const report = await buildClientBundle(".", { external: ["react", "react-dom", "react-dom/client"] })
console.log(
  `build-client: ${report.id} → ${report.outfile} `
  + `(${String(report.bytes)} bytes, ${String(report.stylesheets.length)} stylesheet(s))`,
)
