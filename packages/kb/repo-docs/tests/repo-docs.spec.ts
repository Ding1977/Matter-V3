import { mkdirSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext } from "@matter/storage"
import { discoverRepoDocs, syncRepoDocs } from "../src/index.ts"

const dirs: string[] = []
const actor: ActorContext = { kind: "owner", actorId: "USR-1", workspaceId: "WS-1" }
const REPO_ROOT = fileURLToPath(new URL("../../../..", import.meta.url))
const EXCLUDED = [
  "docs/dependency-catalog.md",
  "docs/module-graph.md",
  "docs/dsh-14-tier-doc-architecture.md",
  "docs/dsh-gate-parity.md",
  "docs/dsh-gates-adoption-plan.md",
  "docs/i18n/pair-example.md",
  "docs/i18n/pair-example.zh.md",
  "docs/AGENTS.md",
] as const

/**
 * Write one file, creating parents.
 * @param root - checkout root.
 * @param path - repository-relative path.
 * @param content - file text.
 */
function put(root: string, path: string, content: string): void {
  const full = join(root, path)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, content)
}

/**
 * Set one file's modification time.
 * @param root - checkout root.
 * @param path - repository-relative path.
 * @param at - epoch milliseconds.
 */
function touch(root: string, path: string, at: number): void {
  const date = new Date(at)
  utimesSync(join(root, path), date, date)
}

/**
 * Fresh checkout plus database.
 * @returns helpers.
 */
function host(): { readonly root: string; readonly db: ReturnType<typeof openMatterDb>; readonly sync: (renames?: readonly { from: string; to: string }[]) => ReturnType<typeof syncRepoDocs> } {
  const dir = mkdtempSync(join(tmpdir(), "matter-repo-docs-"))
  dirs.push(dir)
  const root = join(dir, "repo")
  mkdirSync(root, { recursive: true })
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
  return {
    root,
    db,
    sync: (renames) => syncRepoDocs({
      db, workspaceId: "WS-1", repoId: "matter-v3", root, actor,
      ...(renames === undefined ? {} : { renames }),
    }),
  }
}

/**
 * Fresh database that syncs the real checkout root.
 * @returns helpers.
 */
function realHost(): { readonly db: ReturnType<typeof openMatterDb>; readonly sync: () => ReturnType<typeof syncRepoDocs> } {
  const dir = mkdtempSync(join(tmpdir(), "matter-repo-docs-real-"))
  dirs.push(dir)
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
  return {
    db,
    sync: () => syncRepoDocs({ db, workspaceId: "WS-1", repoId: "matter-v3", root: REPO_ROOT, actor }),
  }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("discoverRepoDocs", () => {
  it("classifies docs and agent notes and filters the frozen exclusion table", () => {
    const { root } = host()
    put(root, "docs/architecture.md", "# 架构\n")
    put(root, "docs/subsystems/pm.md", "# PM 域\n")
    put(root, "docs/AGENTS.md", "# 排除\n")
    put(root, "docs/dependency-catalog.md", "# 生成物\n")
    put(root, "docs/module-graph.md", "# 生成物\n")
    put(root, "docs/dsh-14-tier-doc-architecture.md", "# 过期\n")
    put(root, "docs/dsh-gate-parity.md", "# 过期\n")
    put(root, "docs/dsh-gates-adoption-plan.md", "# 过期\n")
    put(root, "docs/i18n/README.md", "# 保留\n")
    put(root, "docs/i18n/pair-example.md", "# 双语\n")
    put(root, "docs/i18n/pair-example.zh.md", "# 双语\n")
    put(root, "docs/subsystems/AGENTS.md", "# 嵌套排除\n")
    put(root, ".agents/notes/README.md", "# 笔记索引\n")
    put(root, ".agents/notes/proposed/architecture/2026-12-14-x.md", "# 方案 X\n")
    put(root, "README.md", "# 不在范围\n")
    const found = discoverRepoDocs(root)
    expect(found.map((item) => item.repoPath).sort()).toEqual([
      ".agents/notes/README.md",
      ".agents/notes/proposed/architecture/2026-12-14-x.md",
      "docs/architecture.md",
      "docs/i18n/README.md",
      "docs/subsystems/pm.md",
    ])
    const note = found.find((item) => item.repoPath.includes("proposed"))
    expect(note).toMatchObject({ lifecycle: "proposed", noteKey: "architecture/2026-12-14-x.md", docTier: "notes/architecture" })
    expect(found.find((item) => item.repoPath === ".agents/notes/README.md")).toMatchObject({ docTier: "notes" })
    expect(found.find((item) => item.repoPath === "docs/subsystems/pm.md")?.docTier).toBe("subsystems")
  })

  it("reads each candidate's disk modification time", () => {
    const { root } = host()
    put(root, "docs/architecture.md", "# 架构\n")
    touch(root, "docs/architecture.md", 1_735_000_000_123)
    const found = discoverRepoDocs(root).find((item) => item.repoPath === "docs/architecture.md")
    expect(found?.modifiedAt).toBe(1_735_000_000_123)
  })

  it("freezes the first-phase scope of the real checkout at 101 candidates", () => {
    const found = discoverRepoDocs(REPO_ROOT)
    expect(found).toHaveLength(101)
    const paths = found.map((item) => item.repoPath)
    expect(new Set(paths).size).toBe(paths.length)
    for (const excluded of EXCLUDED) expect(paths).not.toContain(excluded)
    expect(paths.some(path => path === "AGENTS.md" || path.endsWith("/AGENTS.md"))).toBe(false)
    expect(paths.every(path => path.startsWith("docs/") || path.startsWith(".agents/notes/"))).toBe(true)
    expect(found.find((item) => item.repoPath === ".agents/notes/README.md")).toMatchObject({ docTier: "notes" })
    const noteKeys = found.map((item) => item.noteKey).filter((key): key is string => key !== undefined)
    expect(noteKeys).toHaveLength(60)
    expect(new Set(noteKeys).size).toBe(noteKeys.length)
    expect(found.filter(item => item.repoPath.startsWith("docs/"))).toHaveLength(40)
    expect(found.filter(item => item.repoPath.startsWith(".agents/notes/"))).toHaveLength(61)
  })

  it("strips the Agent Note gate prefix only for notes paths and falls back when empty", () => {
    const { root } = host()
    put(root, ".agents/notes/implemented/architecture/x.md", "# Agent Note: 标题\n")
    put(root, ".agents/notes/implemented/architecture/upper.md", "# AGENT NOTE:大写标题\n")
    put(root, ".agents/notes/implemented/architecture/empty.md", "# Agent Note:   \n")
    put(root, "docs/x.md", "# Agent Note: 某文\n")
    put(root, "docs/plain.md", "# 普通标题\n")
    put(root, "docs/fallback.md", "正文没有一级标题\n")
    const titles = new Map(discoverRepoDocs(root).map((item) => [item.repoPath, item.title]))
    expect(titles.get(".agents/notes/implemented/architecture/x.md")).toBe("标题")
    expect(titles.get(".agents/notes/implemented/architecture/upper.md")).toBe("大写标题")
    expect(titles.get(".agents/notes/implemented/architecture/empty.md")).toBe("empty")
    expect(titles.get("docs/x.md")).toBe("Agent Note: 某文")
    expect(titles.get("docs/plain.md")).toBe("普通标题")
    expect(titles.get("docs/fallback.md")).toBe("fallback")
  })
})

describe("syncRepoDocs", () => {
  it("creates one pointer row per file with a content hash and no Markdown or block tree", () => {
    const { root, db, sync } = host()
    put(root, "docs/architecture.md", "# 架构\n\n正文")
    touch(root, "docs/architecture.md", 1_735_000_000_123)
    const report = sync()
    expect(report.created).toBe(1)
    expect(report.ids["docs/architecture.md"]).toBe("DOC-1")

    const row = db.read((tx) => tx.documents.get("DOC-1"))
    expect(row).toMatchObject({
      source: "repo",
      repoId: "matter-v3",
      repoPath: "docs/architecture.md",
      docTier: "architecture",
      repoModifiedAt: 1_735_000_000_123,
    })
    expect(row?.md).toBeUndefined()
    expect(row?.blocks).toBeUndefined()
    expect(row?.contentHash).toMatch(/^[0-9a-f]{64}$/)
    db.close()
  })

  it("is idempotent on a second run", () => {
    const { root, db, sync } = host()
    put(root, "docs/architecture.md", "# 架构\n")
    sync()
    const second = sync()
    expect(second).toMatchObject({ created: 0, updated: 0, moved: 0, removed: 0, unchanged: 1 })
    db.close()
  })

  it("updates the metadata hash and modification time in place when the file changes and never stores Markdown", () => {
    const { root, db, sync } = host()
    put(root, "docs/architecture.md", "# 架构\n")
    touch(root, "docs/architecture.md", 1_735_000_000_000)
    const first = sync()
    const before = db.read((tx) => tx.documents.get("DOC-1"))
    put(root, "docs/architecture.md", "# 架构\n\n新增一段")
    touch(root, "docs/architecture.md", 1_735_000_100_456)
    const second = sync()
    expect(second).toMatchObject({ created: 0, updated: 1, moved: 0 })
    expect(second.ids["docs/architecture.md"]).toBe(first.ids["docs/architecture.md"])
    const after = db.read((tx) => tx.documents.get("DOC-1"))
    expect(after?.md).toBeUndefined()
    expect(after?.contentHash).not.toBe(before?.contentHash)
    expect(after?.contentHash).toMatch(/^[0-9a-f]{64}$/)
    expect(after?.repoModifiedAt).toBe(1_735_000_100_456)
    db.close()
  })

  it("refreshes repoModifiedAt when only the file mtime changes and stays idle afterwards", () => {
    const { root, db, sync } = host()
    put(root, "docs/architecture.md", "# 架构\n")
    touch(root, "docs/architecture.md", 1_735_000_000_000)
    sync()
    const first = db.read((tx) => tx.documents.get("DOC-1"))
    expect(first?.repoModifiedAt).toBe(1_735_000_000_000)

    touch(root, "docs/architecture.md", 1_735_000_200_789)
    const refreshed = sync()
    expect(refreshed).toMatchObject({ created: 0, updated: 1, moved: 0, unchanged: 0 })
    const second = db.read((tx) => tx.documents.get("DOC-1"))
    expect(second?.repoModifiedAt).toBe(1_735_000_200_789)
    expect(second?.contentHash).toBe(first?.contentHash)
    expect(second?.rev).toBe((first?.rev ?? 0) + 1)

    const settled = sync()
    expect(settled).toMatchObject({ created: 0, updated: 0, moved: 0, unchanged: 1 })
    expect(db.read((tx) => tx.documents.get("DOC-1"))?.repoModifiedAt).toBe(1_735_000_200_789)
    db.close()
  })

  it("keeps the same id when an agent note changes lifecycle", () => {
    const { root, db, sync } = host()
    put(root, ".agents/notes/proposed/architecture/2026-12-14-x.md", "# 方案 X\n")
    const first = sync()
    const id = first.ids[".agents/notes/proposed/architecture/2026-12-14-x.md"]
    expect(id).toBeDefined()

    renameSync(
      join(root, ".agents/notes/proposed/architecture/2026-12-14-x.md"),
      (mkdirSync(join(root, ".agents/notes/implemented/architecture"), { recursive: true }),
      join(root, ".agents/notes/implemented/architecture/2026-12-14-x.md")),
    )
    const second = sync()
    expect(second.created).toBe(0)
    expect(second.moved).toBe(1)
    expect(second.ids[".agents/notes/implemented/architecture/2026-12-14-x.md"]).toBe(id)
    expect(db.read((tx) => tx.documents.get(id ?? ""))?.lifecycle).toBe("implemented")
    expect(db.read((tx) => tx.documents.get(id ?? ""))?.md).toBeUndefined()
    db.close()
  })

  it("follows a rename supplied by git", () => {
    const { root, db, sync } = host()
    put(root, "docs/old-name.md", "# 标题\n")
    const first = sync()
    renameSync(join(root, "docs/old-name.md"), join(root, "docs/new-name.md"))
    const second = sync([{ from: "docs/old-name.md", to: "docs/new-name.md" }])
    expect(second.moved).toBe(1)
    expect(second.ids["docs/new-name.md"]).toBe(first.ids["docs/old-name.md"])
    db.close()
  })

  it("follows a moved file by content fingerprint", () => {
    const { root, db, sync } = host()
    put(root, "docs/guide.md", "# 指南\n\n内容")
    const first = sync()
    renameSync(join(root, "docs/guide.md"), (mkdirSync(join(root, "docs/user"), { recursive: true }), join(root, "docs/user/guide.md")))
    const second = sync()
    expect(second.moved).toBe(1)
    expect(second.ids["docs/user/guide.md"]).toBe(first.ids["docs/guide.md"])
    db.close()
  })

  it("soft-deletes a document whose file disappeared", () => {
    const { root, db, sync } = host()
    put(root, "docs/architecture.md", "# 架构\n")
    put(root, "docs/development.md", "# 开发\n")
    sync()
    rmSync(join(root, "docs/development.md"))
    const second = sync()
    expect(second).toMatchObject({ removed: 1, unchanged: 1, created: 0 })
    const live = db.read((tx) => tx.documents.listByRepo("WS-1", "matter-v3"))
    expect(live.map((row) => row.repoPath)).toEqual(["docs/architecture.md"])
    db.close()
  })

  it("derives status and lifecycle from the repository path, clears lifecycle on move, and only logs real changes", () => {
    const { root, db, sync } = host()
    put(root, "docs/architecture.md", "# 架构\n")
    put(root, ".agents/notes/proposed/architecture/2026-12-14-x.md", "# 方案 X\n")
    sync()
    const doc = db.read(tx => tx.documents.list("WS-1").find(row => row.repoPath === "docs/architecture.md"))
    const note = db.read(tx => tx.documents.list("WS-1").find(row => row.repoPath?.includes(".agents/notes")))
    expect(doc?.status).toBe("implemented")
    expect(note?.status).toBe("proposed")
    expect(note?.lifecycle).toBe("proposed")

    renameSync(
      join(root, ".agents/notes/proposed/architecture/2026-12-14-x.md"),
      (mkdirSync(join(root, "docs"), { recursive: true }), join(root, "docs/guide.md")),
    )
    const moved = sync()
    expect(moved.moved).toBe(1)
    const updated = db.read(tx => tx.documents.get(note?.id ?? ""))
    expect(updated?.status).toBe("implemented")
    expect(updated?.lifecycle).toBeUndefined()
    expect(updated?.docTier).toBe("guide")
    const unchanged = sync()
    expect(unchanged.unchanged).toBe(2)
    db.close()
  })
})
