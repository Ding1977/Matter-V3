import { build } from "esbuild"
import { fileURLToPath } from "node:url"
import path from "node:path"

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, "..")

await build({
  entryPoints: [path.join(root, "gui-src/init.ts")],
  outfile: path.join(root, "gui/init.js"),
  bundle: true,
  format: "cjs",
  target: "es2021",
  platform: "neutral",
  external: ["@opencode/plugin", "@opencode/ui", "@rune/signal"],
  legalComments: "none",
  logLevel: "info",
  // The CJS export assignment is deliberate for the host module loader.
  logOverride: { "commonjs-variable-in-esm": "silent" },
})
