import { readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

/** Official client modules the Matter client plugin is allowed to import. */
const ALLOWED_OFFICIAL_CLIENT_IMPORTS = new Set([
  "@deepseek-ai/dsh-client-ui-primitives/client",
])

/** Collect every TypeScript source under `src/client`. */
function sources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) sources(path, out)
    else if (/\.(?:ts|tsx)$/.test(entry)) out.push(path)
  }
  return out
}

describe("ui-matter client bundle boundary", () => {
  it("only imports the shared official primitives among Harness client packages", () => {
    const files = sources(join(import.meta.dirname, "..", "src", "client"))
    expect(files.length).toBeGreaterThan(0)
    const offenders = files.flatMap((file) => {
      const text = readFileSync(file, "utf8")
      const matches = [...text.matchAll(/from\s+["'](@deepseek-ai\/[^"']+)["']/g)]
      return matches
        .map((match) => match[1] ?? "")
        .filter((specifier) => !ALLOWED_OFFICIAL_CLIENT_IMPORTS.has(specifier))
        .map((specifier) => `${file}: from ${specifier}`)
    })
    expect(offenders).toEqual([])
  })
})
