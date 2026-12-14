import { createHash } from "node:crypto"
import { readFileSync, readdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const themeDir = join(root, "themes", "opencode")
const out = join(root, "src", "themes.generated.ts")

const files = readdirSync(themeDir).filter(file => file.endsWith(".json")).sort()
const themes = files.map((file) => {
  const text = readFileSync(join(themeDir, file), "utf8")
  const theme = JSON.parse(text)
  return { file, hash: createHash("sha256").update(text).digest("hex").slice(0, 16), theme }
})

const lines = [
  "/**",
  " * Generated from `themes/opencode/*.json` by `scripts/generate-themes.mjs`.",
  " * Do not edit by hand; update the vendored files and regenerate.",
  " *",
  " * @module @matter/ui-appearance/themes",
  " */",
  "",
  'import type { OpenCodeThemeFile } from "./types.ts"',
  "",
  'const source = { product: "OpenCode Desktop", version: "2.5.1" } as const',
  "",
  "export const THEME_SOURCE = source",
  "",
  "export const THEME_SOURCE_FILES: Readonly<Record<string, string>> = {",
  ...themes.map(({ file, hash }) => `  ${JSON.stringify(file)}: ${JSON.stringify(hash)},`),
  "}",
  "",
  "export const OPENCODE_THEMES: readonly OpenCodeThemeFile[] = [",
  ...themes.flatMap(({ theme }) => [
    "  {",
    `    id: ${JSON.stringify(theme.id)},`,
    `    name: ${JSON.stringify(theme.name)},`,
    `    light: ${JSON.stringify(theme.light, null, 2).replaceAll("\n", "\n    ")},`,
    `    dark: ${JSON.stringify(theme.dark, null, 2).replaceAll("\n", "\n    ")},`,
    "  },",
  ]),
  "]",
  "",
]
writeFileSync(out, lines.join("\n"))
console.log(`generate-themes: wrote ${out} (${themes.length} themes)`)
