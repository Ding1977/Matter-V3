import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { OPENCODE_THEMES, THEME_SOURCE, THEME_SOURCE_FILES } from "../src/themes.generated.ts"

const themeDir = new URL("../themes/opencode/", import.meta.url)

describe("vendored OpenCode themes", () => {
  it("pins the source and records one hash per file", () => {
    expect(THEME_SOURCE).toEqual({ product: "OpenCode Desktop", version: "2.5.1" })
    expect(OPENCODE_THEMES).toHaveLength(47)
    expect(Object.keys(THEME_SOURCE_FILES)).toHaveLength(47)
  })

  it("matches the generated hashes to the vendored files", () => {
    for (const [file, expected] of Object.entries(THEME_SOURCE_FILES)) {
      const text = readFileSync(fileURLToPath(new URL(file, themeDir)), "utf8")
      expect(createHash("sha256").update(text).digest("hex").slice(0, 16), file).toBe(expected)
    }
  })

  it("keeps the Dune seed stable", () => {
    const dune = OPENCODE_THEMES.find((theme) => theme.id === "dune")
    expect(dune?.name).toBe("Dune")
    expect(dune?.light.palette.neutral).toBe("#f6ebd2")
    expect(dune?.dark.palette.ink).toBe("#f0e9d6")
  })
})
