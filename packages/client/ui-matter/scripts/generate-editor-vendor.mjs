/**
 * Regenerate the vendored BlockNote/Mantine editor assets in this package.
 *
 * The shared implementation lives at the repository root; this wrapper keeps the
 * package script path inside the package (a `../` path in `package.json` scripts is
 * rejected by `verify-package-scripts`).
 */

import { spawnSync } from "node:child_process"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const generator = join(here, "..", "..", "..", "..", "scripts", "generate-editor-vendor.mjs")
const result = spawnSync(process.execPath, [generator, ...process.argv.slice(2)], { stdio: "inherit" })
process.exitCode = result.status ?? 2
