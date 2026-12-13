import { build } from "esbuild"
import { readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const bundle = join(root, "lib", "client-bundle.cjs")
await build({
  entryPoints: [join(root, "lib", "client", "index.js")],
  bundle: true,
  format: "cjs",
  platform: "browser",
  target: "es2022",
  external: ["react", "react-dom"],
  loader: { ".css": "empty" },
  outfile: bundle,
  logLevel: "silent",
})
const code = readFileSync(bundle, "utf8")
const wrapped = `window.__ModuleLoader__.load({id:"@matter/ui-settings-models",factory:require=>{var module={exports:{}};\n${code}\nreturn module.exports;}});\n`
writeFileSync(join(root, "lib", "client.js"), wrapped)
