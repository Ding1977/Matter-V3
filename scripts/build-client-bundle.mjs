/**
 * Browser bundle for one Matter client plugin.
 *
 * The output is the exact shape the DSH module loader expects:
 *
 * ```text
 * window.__ModuleLoader__.load({ id, factory: require => …, meta: () => ({ stylesheets }) })
 * ```
 *
 * CSS Modules are handled here, not by a bundler default. The DSH renderer reads
 * `meta().stylesheets[<source path>].text()` and injects the result, so class names
 * must already be scoped when the text is produced. esbuild's `local-css` names a
 * class `<file>_<local>`, which collides across packages (two templates both own
 * `.root`); official bundles use a six-character prefix per stylesheet instead, and
 * this plugin reproduces that.
 *
 * Usage:
 *   node scripts/build-client-bundle.mjs packages/client/ui-matter
 *
 * @module scripts/build-client-bundle
 */

import { createHash } from "node:crypto"
import { readFileSync, realpathSync, writeFileSync, mkdirSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"

const here = dirname(fileURLToPath(import.meta.url))

/**
 * Read the plugin identity and entry from a package manifest.
 * @param packageDir - absolute package directory.
 * @returns the module id and absolute entry path.
 */
function readManifest(packageDir) {
  const manifest = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"))
  const client = manifest.dsh?.client
  if (client === undefined || typeof client.entry !== "string") {
    throw new Error(`${manifest.name ?? packageDir}: package.json needs dsh.client.entry`)
  }
  if (typeof manifest.name !== "string") throw new Error(`${packageDir}: package.json needs name`)
  return { id: manifest.name, entry: resolve(packageDir, client.entry) }
}

/**
 * Six-character scope for one stylesheet, derived from its package-relative path so
 * rebuilds and machines agree. Mirrors the `<Scope>_<local>` shape official bundles use.
 * @param path - package-relative stylesheet path.
 * @returns the scope, starting with an uppercase letter like the official bundles.
 */
function scopeOf(path) {
  const digest = createHash("sha1").update(path).digest()
  const alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"
  let value = ""
  for (let index = 0; index < 6; index += 1) value += alphabet[digest[index] % alphabet.length]
  return value[0].toUpperCase() + value.slice(1)
}

/**
 * Rewrite class selectors in one stylesheet and collect the exported mapping.
 *
 * Only `.name` selectors are touched. Numeric fragments (`.5px`), custom properties
 * (`--tpl-space-1`), and attribute values stay as written. Comments are stripped from
 * the bundle: they reference class names that no longer exist after scoping, and they
 * are not needed at runtime.
 * @param source - stylesheet text.
 * @param scope - class-name prefix.
 * @returns scoped CSS and the `{ local: scoped }` export.
 */
function scopeCss(source, scope) {
  const mapping = new Map()
  const css = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(?<![\w-])\.([A-Za-z_][\w-]*)/g, (_match, local) => {
      mapping.set(local, `${scope}_${local}`)
      return `.${scope}_${local}`
    })
    .replace(/\n{3,}/g, "\n\n")
  return { css, exports: Object.fromEntries(mapping) }
}

/**
 * esbuild plugin that turns `*.module.css` into a JS module plus one stylesheet entry.
 * @param packageDir - package root, used for the stylesheet key.
 * @param stylesheets - collects `path → scoped css`.
 * @returns the plugin.
 */
function cssModules(packageDir, stylesheets) {
  return {
    name: "matter-css-modules",
    setup(context) {
      context.onResolve({ filter: /\.module\.css$/ }, (args) => ({
        path: resolve(args.resolveDir, args.path),
        namespace: "matter-css-module",
      }))
      context.onLoad({ filter: /.*/, namespace: "matter-css-module" }, (args) => {
        const key = relative(packageDir, args.path).split("\\").join("/")
        const scope = scopeOf(key)
        const { css, exports } = scopeCss(readFileSync(args.path, "utf8"), scope)
        stylesheets.set(key, css)
        return { contents: `export default ${JSON.stringify(exports)};`, loader: "js" }
      })
    },
  }
}

/** Packages the browser module loader provides to every client bundle. */
export const DEFAULT_CLIENT_EXTERNALS = ["react", "react-dom", "react-dom/client", "@deepseek-ai/*"]

/**
 * Build one client bundle.
 * @param packageDir - absolute package directory.
 * @param options - optional build overrides.
 * @param options.external - module specifiers left to the loader (defaults to {@link DEFAULT_CLIENT_EXTERNALS}).
 * @returns the written bundle path.
 */
export async function buildClientBundle(packageDir, options = {}) {
  // esbuild resolves imports to their real path, which differs from `tmpdir()` on macOS
  // (`/var` vs `/private/var`); normalising here keeps the stylesheet key package-relative.
  const root = realpathSync(packageDir)
  const { id, entry } = readManifest(root)
  const stylesheets = new Map()
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "browser",
    target: "es2022",
    external: options.external ?? DEFAULT_CLIENT_EXTERNALS,
    loader: { ".css": "empty" },
    plugins: [cssModules(root, stylesheets)],
    logLevel: "silent",
  })

  const code = result.outputFiles.find((file) => !file.path.endsWith(".css"))?.text
  if (code === undefined) throw new Error(`${id}: esbuild produced no script output`)

  const entries = [...stylesheets.entries()]
    .map(([path, css]) => `${JSON.stringify(path)}:{text:()=>${JSON.stringify(css)}}`)
    .join(",")
  const wrapped = [
    "window.__ModuleLoader__.load({",
    `id:${JSON.stringify(id)},`,
    "factory:require=>{var module={exports:{}};",
    code,
    "return module.exports},",
    entries === "" ? "" : `meta:()=>({stylesheets:{${entries}}}),`,
    "});",
    "",
  ].join("\n")

  const outDir = join(root, "lib")
  mkdirSync(outDir, { recursive: true })
  const outfile = join(outDir, "client.js")
  writeFileSync(outfile, wrapped)
  return { outfile, id, stylesheets: [...stylesheets.keys()], bytes: wrapped.length }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(here, "build-client-bundle.mjs")) {
  const packageDir = process.argv[2]
  if (packageDir === undefined) {
    console.error("usage: node scripts/build-client-bundle.mjs <package-dir>")
    process.exitCode = 2
  } else {
    const report = await buildClientBundle(resolve(packageDir))
    console.log(
      `build-client-bundle: ${report.id} → ${report.outfile} (${String(report.bytes)} bytes, `
      + `${String(report.stylesheets.length)} stylesheet(s))`,
    )
  }
}
