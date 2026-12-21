import { build } from "esbuild"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import path from "node:path"

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, "..")
const syncScriptSource = readFileSync(path.join(root, "scripts/sync-web-profile.mjs"), "utf8")

await build({
  entryPoints: [path.join(root, "gui-src/init.ts")],
  outfile: path.join(root, "gui/init.js"),
  bundle: true,
  format: "cjs",
  target: "es2021",
  platform: "neutral",
  external: ["@opencode/plugin", "@opencode/ui", "@rune/signal"],
  define: { __OC_DSH_WEB_SYNC_SCRIPT__: JSON.stringify(syncScriptSource) },
  legalComments: "none",
  logLevel: "info",
  logOverride: { "commonjs-variable-in-esm": "silent" },
})
