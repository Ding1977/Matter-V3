/**
 * Regenerate the vendored BlockNote/Mantine editor assets in `@matter/ui-matter`.
 *
 * The five generated files under `packages/client/ui-matter/src/client/editor`
 * are derived from the installed `@blocknote/core`, `@blocknote/react`,
 * `@blocknote/mantine`, and `@mantine/core` packages so the repository does not
 * hand-copy upstream CSS or dictionaries. The output is byte-identical to what
 * those packages ship plus the documented local overrides (annotation copy and
 * the compact toolbar's `text_style`/`list`/`more` labels).
 *
 * Usage:
 *   node scripts/generate-editor-vendor.mjs            # write generated files
 *   node scripts/generate-editor-vendor.mjs --check    # exit 1 when files drift
 *   node scripts/generate-editor-vendor.mjs --version <x.y.z>  # record a version
 *
 * The version defaults to the `@blocknote/*` dependency version in
 * `packages/client/ui-matter/package.json` and must match the installed
 * packages so a stale `node_modules` cannot silently regenerate old content
 * under a new version header.
 *
 * @module scripts/generate-editor-vendor
 */

import { readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, "..")
const PACKAGE_DIR = join(root, "packages", "client", "ui-matter")
const EDITOR_DIR = join(PACKAGE_DIR, "src", "client", "editor")

/** Local copy and label overrides kept on top of the upstream dictionaries. */
const LOCAL_DICTIONARY = {
  en: {
    commentTooltip: "Add annotation",
    formatting: {
      text_style: { label: "Aa", tooltip: "Text style" },
      list: { tooltip: "List" },
      more: { tooltip: "More" },
    },
    annotation: {
      placeholder: "Add annotation…",
      send: "Send annotation",
      resolve: "Resolve",
      delete: "Delete annotation",
      close: "Close",
      promptLabel: "Annotation",
      sessionSending: "Adding to conversation input…",
      sessionSent: "Added to conversation input",
      sessionFailed: "Failed to add to conversation input",
      sessionUnavailable: "No conversation window available",
      openSession: "Open conversation",
      retrySend: "Retry",
    },
  },
  zh: {
    commentTooltip: "添加批注",
    formatting: {
      text_style: { label: "Aa", tooltip: "文本样式" },
      list: { tooltip: "列表" },
      more: { tooltip: "更多" },
    },
    annotation: {
      placeholder: "添加批注…",
      send: "发送批注",
      resolve: "解决",
      delete: "删除批注",
      close: "关闭",
      promptLabel: "批注",
      sessionSending: "正在填入会话输入框…",
      sessionSent: "已填入会话输入框",
      sessionFailed: "填入会话输入框失败",
      sessionUnavailable: "没有可用的会话窗口",
      openSession: "打开会话",
      retrySend: "重试",
    },
  },
}

/** Formatting-toolbar keys emitted as single-line objects, matching the vendored dictionaries. */
const INLINE_OBJECT_PATHS = new Set([
  "formatting_toolbar.text_style",
  "formatting_toolbar.list",
  "formatting_toolbar.more",
])

/**
 * Read one package manifest.
 * @param dir - absolute package directory.
 * @returns the parsed manifest.
 */
function readManifest(dir) {
  return JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))
}

/**
 * Resolve a module specifier from `@matter/ui-matter` so the generator reads the
 * versions that package imports, not the root hoist.
 * @param specifier - module specifier.
 * @returns the resolved file path.
 */
function resolveFromPackage(specifier) {
  return createRequire(join(PACKAGE_DIR, "package.json")).resolve(specifier)
}

/**
 * Read the requested or declared BlockNote version and verify it is installed.
 * @param args - CLI arguments after the command (optional `--version <x>`).
 * @returns the version string.
 */
function readVersion(args) {
  const flag = args.indexOf("--version")
  const declared = readManifest(PACKAGE_DIR).dependencies
  const recorded = flag >= 0 ? args[flag + 1] : declared["@blocknote/core"]
  if (recorded === undefined || recorded === "") {
    throw new Error("version is missing; pass --version <x.y.z> or declare @blocknote/core")
  }
  for (const name of ["@blocknote/core", "@blocknote/react", "@blocknote/mantine"]) {
    const installed = readManifest(join(PACKAGE_DIR, "node_modules", ...name.split("/"))).version
    if (installed !== recorded) {
      throw new Error(`${name} installed version ${installed} does not match requested ${recorded}; run pnpm install first`)
    }
  }
  return recorded
}

/**
 * Read the installed version of one dependency.
 * @param name - package name.
 * @returns the version string.
 */
function installedVersion(name) {
  return readManifest(join(PACKAGE_DIR, "node_modules", ...name.split("/"))).version
}

/**
 * Serialize text as a JavaScript string literal, escaping non-ASCII characters
 * the way the vendored stylesheet constants do.
 * @param text - raw text.
 * @returns quoted literal.
 */
function cssLiteral(text) {
  return JSON.stringify(text).replace(/[\u0080-\uffff]/g, char =>
    `\\u${char.codePointAt(0).toString(16).padStart(4, "0")}`)
}

/**
 * Render one vendored stylesheet module.
 * @param name - exported constant name.
 * @param header - source header comment line.
 * @param moduleHeader - module JSDoc line.
 * @param css - stylesheet text.
 * @returns file contents.
 */
function stylesheetModule(name, header, moduleHeader, css) {
  return `/** ${moduleHeader} */\nexport const ${name} = ${cssLiteral(`${header}\n${css}`)}\n`
}

/**
 * Build the core stylesheet file from `@blocknote/core/style.css`.
 * @param version - BlockNote version for the header.
 * @param coreCss - stylesheet text.
 * @returns file contents.
 */
function coreVendor(version, coreCss) {
  return stylesheetModule(
    "blocknoteCoreCss",
    `/* Vendored from @blocknote/core ${version} (MIT); exact copy, used as inline CSS text. */`,
    "Vendored stylesheet text (core.css, MIT).",
    coreCss,
  )
}

/**
 * Build the react stylesheet file from `@blocknote/react/style.css`.
 * @param version - BlockNote version for the header.
 * @param reactCss - stylesheet text.
 * @returns file contents.
 */
function reactVendor(version, reactCss) {
  return stylesheetModule(
    "blocknoteReactCss",
    `/* Vendored from @blocknote/react ${version} (MIT); exact copy, used as inline CSS text. */`,
    "Vendored stylesheet text (react.css, MIT).",
    reactCss,
  )
}

/**
 * Inline the Mantine component styles imported by `@blocknote/mantine`'s
 * `mantineStyles.css`, then append `blocknoteStyles.css` with its react import
 * replaced by a pointer comment (react CSS lives in `react.ts`).
 * @param version - BlockNote version for the header.
 * @param mantineVersion - Mantine version for the header.
 * @param materials - raw stylesheet texts.
 * @returns file contents.
 */
function mantineVendor(version, mantineVersion, materials) {
  const expanded = materials.mantineStyles.replace(
    /@import url\("(@mantine\/core\/[^"]+)"\);\n/g,
    (_match, specifier) => {
      const file = specifier.slice("@mantine/core/".length)
      const body = readFileSync(resolveFromPackage(specifier), "utf8").replace(/\n+$/, "")
      return `/* @mantine/core/styles/${file.split("/").pop()} */\n${body}\n\n`
    },
  )
  const blocknoteStyles = materials.blocknoteStyles.replace(
    '@import url("@blocknote/react/style.css");\n',
    "\n/* @blocknote/react styles are vendored in react.ts. */\n",
  )
  const css = `/* Vendored from @blocknote/mantine ${version} (MIT). */\n${expanded}${blocknoteStyles}`
  const header = `/** Vendored from @blocknote/mantine ${version} and @mantine/core ${mantineVersion} (MIT). Mantine component CSS is inlined rather than imported from the page origin. */`
  return `${header}\nexport const blocknoteMantineStylesCss = ${cssLiteral(css)}\n`
}

/**
 * Clone an upstream dictionary as plain JSON, dropping its function-valued keys
 * (the vendored copy holds strings only).
 * @param value - upstream dictionary object.
 * @returns a JSON-safe copy.
 */
function stringOnly(value) {
  return JSON.parse(JSON.stringify(value))
}

/**
 * Merge upstream dictionaries with the local overrides and key order expected by
 * the vendored files.
 * @param name - dictionary name (`en` or `zh`).
 * @param upstream - upstream dictionary object.
 * @returns the merged dictionary.
 */
function mergeDictionary(name, upstream) {
  const local = LOCAL_DICTIONARY[name]
  const copy = stringOnly(upstream)
  copy.formatting_toolbar.comment = { tooltip: local.commentTooltip }
  const formatting = {
    text_style: local.formatting.text_style,
    list: local.formatting.list,
    more: local.formatting.more,
    ...copy.formatting_toolbar,
  }
  copy.formatting_toolbar = formatting
  const merged = {}
  for (const [key, value] of Object.entries(copy)) {
    if (key === "annotation") continue
    merged[key] = value
    if (key === "link_toolbar") merged.annotation = local.annotation
  }
  return merged
}

/**
 * Serialize dictionary values the way the vendored locale files are written:
 * non-ASCII characters become `\uXXXX` escapes except in `en` annotation copy.
 * @param value - string value.
 * @param literal - whether the string is in an inline-object label or annotation copy.
 * @param name - dictionary name.
 * @returns quoted literal.
 */
function localeLiteral(value, literal, name) {
  if (literal && name === "en") return JSON.stringify(value)
  return JSON.stringify(value).replace(/[\u0080-\uffff]/g, char =>
    `\\u${char.codePointAt(0).toString(16).padStart(4, "0")}`)
}

/**
 * Render a JSON-like object/array tree with two-space indentation.
 * @param value - value to render.
 * @param indent - indentation depth.
 * @param path - dotted path from the dictionary root.
 * @param name - dictionary name.
 * @returns rendered source text.
 */
function renderDictionaryValue(value, indent, path, name) {
  const pad = "  ".repeat(indent)
  if (typeof value === "string") {
    return localeLiteral(value, path.startsWith("annotation"), name)
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]"
    const lines = value.map(item => `${pad}  ${renderDictionaryValue(item, indent + 1, path, name)}`)
    return `[\n${lines.join(",\n")}\n${pad}]`
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value)
    if (entries.length === 0) return "{}"
    if (INLINE_OBJECT_PATHS.has(path)) {
      const parts = entries.map(([key, item]) =>
        `${localeLiteral(key, false, name)}: ${localeLiteral(String(item), true, name)}`)
      return `{ ${parts.join(", ")} }`
    }
    const lines = entries.map(([key, item]) =>
      `${pad}  ${localeLiteral(key, false, name)}: ${renderDictionaryValue(item, indent + 1, path === "" ? key : `${path}.${key}`, name)}`)
    return `{\n${lines.join(",\n")}\n${pad}}`
  }
  throw new Error(`unsupported dictionary value at ${path}: ${typeof value}`)
}

/**
 * Render one vendored locale module.
 * @param name - dictionary name (`en` or `zh`).
 * @param version - BlockNote version for the header.
 * @param merged - merged dictionary object.
 * @returns file contents.
 */
function localeModule(name, version, merged) {
  return `/** Generated ${name} dictionary from @blocknote/core ${version} (MPL-2.0). */\n`
    + `export const ${name} = ${renderDictionaryValue(merged, 0, "", name)}\n`
}

/**
 * Build the full set of generated files in memory, keyed by absolute path.
 * @param version - BlockNote version.
 * @returns the generated file map.
 */
async function generate(version) {
  const mantineVersion = installedVersion("@mantine/core")
  const coreCss = readFileSync(resolveFromPackage("@blocknote/core/style.css"), "utf8")
  const reactCss = readFileSync(resolveFromPackage("@blocknote/react/style.css"), "utf8")
  const blocknoteStyles = readFileSync(resolveFromPackage("@blocknote/mantine/blocknoteStyles.css"), "utf8")
  const mantineStyles = readFileSync(
    join(dirname(resolveFromPackage("@blocknote/mantine/blocknoteStyles.css")), "mantineStyles.css"),
    "utf8",
  )
  const locales = await import(`file://${resolveFromPackage("@blocknote/core/locales")}`)
  const files = new Map([
    [join(EDITOR_DIR, "vendor", "core.ts"), coreVendor(version, coreCss)],
    [join(EDITOR_DIR, "vendor", "react.ts"), reactVendor(version, reactCss)],
    [
      join(EDITOR_DIR, "vendor", "mantine-blocknote.ts"),
      mantineVendor(version, mantineVersion, { blocknoteStyles, mantineStyles }),
    ],
    [join(EDITOR_DIR, "en-locale.ts"), localeModule("en", version, mergeDictionary("en", locales.en))],
    [join(EDITOR_DIR, "zh-locale.ts"), localeModule("zh", version, mergeDictionary("zh", locales.zh))],
  ])
  return files
}

/**
 * Summarize the first differing line of two texts.
 * @param file - relative path used in the report.
 * @param expected - generated text.
 * @param actual - on-disk text.
 * @returns a one-line diff summary.
 */
function diffSummary(file, expected, actual) {
  const want = expected.split("\n")
  const got = actual.split("\n")
  const length = Math.max(want.length, got.length)
  for (let index = 0; index < length; index += 1) {
    if (want[index] !== got[index]) {
      return `${file}:${index + 1} differs (${JSON.stringify((want[index] ?? "").slice(0, 80))} vs ${JSON.stringify((got[index] ?? "").slice(0, 80))}); `
        + `generated ${expected.length} bytes, on disk ${actual.length} bytes`
    }
  }
  return `${file}: trailing bytes differ`
}

/**
 * Run the generator in check or write mode.
 * @param args - CLI arguments.
 * @returns process exit code.
 */
async function main(args) {
  const check = args.includes("--check")
  const version = readVersion(args)
  const files = await generate(version)
  if (check) {
    const mismatches = []
    for (const [file, expected] of files) {
      let actual
      try {
        actual = readFileSync(file, "utf8")
      } catch {
        mismatches.push(`${relative(root, file)}: missing (run node scripts/generate-editor-vendor.mjs)`)
        continue
      }
      if (actual !== expected) mismatches.push(diffSummary(relative(root, file), expected, actual))
    }
    if (mismatches.length > 0) {
      for (const line of mismatches) console.error(`generate-editor-vendor: ${line}`)
      console.error(`generate-editor-vendor: ${String(mismatches.length)} vendored file(s) out of date`)
      return 1
    }
    console.log(`generate-editor-vendor: ${String(files.size)} vendored file(s) match @blocknote/core ${version}`)
    return 0
  }
  for (const [file, contents] of files) writeFileSync(file, contents)
  console.log(`generate-editor-vendor: wrote ${String(files.size)} file(s) from @blocknote/core ${version}`)
  return 0
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(here, "generate-editor-vendor.mjs")) {
  try {
    process.exitCode = await main(process.argv.slice(2))
  } catch (error) {
    console.error(`generate-editor-vendor: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
