import { readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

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
  it("never imports an official Harness client package from client sources", () => {
    const files = sources(join(import.meta.dirname, "..", "src", "client"))
    expect(files.length).toBeGreaterThan(0)
    const offenders = files.flatMap((file) => {
      const text = readFileSync(file, "utf8")
      const matches = text.match(/from\s+["'](@deepseek-ai\/[^"']+)["']/g) ?? []
      return matches.map((match) => `${file}: ${match}`)
    })
    expect(offenders).toEqual([])
  })
})
