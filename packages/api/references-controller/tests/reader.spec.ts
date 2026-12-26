import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import type { DocumentRecord } from "@matter/storage"
import { createRepoReader } from "../src/index.ts"

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function repoRecord(repoId: string | undefined, repoPath: string | undefined, source = "repo"): DocumentRecord {
  return { source, repoId, repoPath } as unknown as DocumentRecord
}

describe("createRepoReader", () => {
  it("reads repo Markdown inside the mapped root and rejects unknown repos or escaping paths", () => {
    const dir = mkdtempSync(join(tmpdir(), "matter-repo-reader-"))
    dirs.push(dir)
    const root = join(dir, "checkout")
    const outside = join(dir, "outside.md")
    writeFileSync(outside, "# outside\n")
    mkdirSync(join(root, "docs"), { recursive: true })
    writeFileSync(join(root, "docs", "guide.md"), "# Guide\n")
    const read = createRepoReader({ "matter-v3": root })

    expect(read(repoRecord("matter-v3", "docs/guide.md"))).toBe("# Guide\n")
    expect(read(repoRecord("other", "docs/guide.md"))).toBeUndefined()
    expect(read(repoRecord("matter-v3", "../outside.md"))).toBeUndefined()
    expect(read(repoRecord("matter-v3", outside))).toBeUndefined()
    expect(read(repoRecord("matter-v3", "docs/missing.md"))).toBeUndefined()
    expect(read(repoRecord(undefined, "docs/guide.md"))).toBeUndefined()
    expect(read(repoRecord("matter-v3", undefined))).toBeUndefined()
    expect(read(repoRecord("matter-v3", "docs/guide.md", "matter"))).toBeUndefined()
  })
})
