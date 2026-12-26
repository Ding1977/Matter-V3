import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { addMember, bootstrap, issueToken } from "../src/admin.ts"
import { parseServerOptions } from "../src/cli.ts"
import { startMatterServer, type RunningMatterServer } from "../src/server.ts"

const dirs: string[] = []
const servers: RunningMatterServer[] = []

interface Seeded {
  readonly dir: string
  readonly dbFile: string
  readonly ownerToken: string
  readonly adminToken: string
  readonly memberToken: string
  readonly viewerToken: string
}

function seed(): Seeded {
  const dir = mkdtempSync(join(tmpdir(), "matter-repo-docs-server-"))
  dirs.push(dir)
  const dbFile = join(dir, "matter.sqlite")
  const owner = bootstrap({ dbFile, workspaceId: "WS-1", email: "owner@example.com", name: "Owner" })
  addMember({ dbFile, workspaceId: "WS-1", email: "admin@example.com", name: "Admin", role: "admin" })
  addMember({ dbFile, workspaceId: "WS-1", email: "member@example.com", name: "Member", role: "member" })
  addMember({ dbFile, workspaceId: "WS-1", email: "viewer@example.com", name: "Viewer", role: "viewer" })
  return {
    dir,
    dbFile,
    ownerToken: owner.token,
    adminToken: issueToken({ dbFile, workspaceId: "WS-1", login: "admin@example.com" }).token,
    memberToken: issueToken({ dbFile, workspaceId: "WS-1", login: "member@example.com" }).token,
    viewerToken: issueToken({ dbFile, workspaceId: "WS-1", login: "viewer@example.com" }).token,
  }
}

function put(root: string, relativePath: string, text: string): void {
  const full = join(root, relativePath)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, text, "utf8")
}

function touch(root: string, relativePath: string, at: number): void {
  const date = new Date(at)
  utimesSync(join(root, relativePath), date, date)
}

function git(root: string, args: readonly string[]): string {
  return execFileSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  })
}

/** Temporary git checkout with 4 indexable files and 3 non-candidates. */
function makeCheckout(): string {
  const dir = mkdtempSync(join(tmpdir(), "matter-repo-docs-checkout-"))
  dirs.push(dir)
  const root = join(dir, "repo")
  put(root, "docs/a.md", "# 文档 A\n\n正文独有标记 token-xyz。\n\n见 [外链](https://example.com/a)。\n")
  put(root, "docs/subsystems/b.md", "# 规范 B\n\n子系统正文。\n")
  put(root, ".agents/notes/README.md", "# 笔记索引\n\n根笔记说明。\n")
  put(root, ".agents/notes/proposed/architecture/2026-12-24-note.md", "# 方案笔记\n\n提案正文。\n")
  put(root, "AGENTS.md", "# 根规则不在范围\n")
  put(root, "docs/AGENTS.md", "# 排除的规则\n")
  put(root, "README.md", "# 不在范围\n")
  git(root, ["init", "-q"])
  git(root, ["config", "user.email", "test@example.com"])
  git(root, ["config", "user.name", "Test"])
  git(root, ["add", "-A"])
  git(root, ["commit", "-q", "-m", "init"])
  return root
}

async function serve(seeded: Seeded, options: Partial<Parameters<typeof startMatterServer>[0]> = {}): Promise<RunningMatterServer> {
  const server = await startMatterServer({
    host: "127.0.0.1",
    port: 0,
    dbFile: seeded.dbFile,
    workspaceId: "WS-1",
    now: () => 1_000,
    ...options,
  })
  servers.push(server)
  return server
}

async function trigger(server: RunningMatterServer, token: string | undefined): Promise<{ status: number; body: any }> {
  const response = await fetch(`${server.url}/api/v1/repo-docs/sync`, {
    method: "POST",
    headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
  })
  return { status: response.status, body: await response.json() as unknown }
}

async function call(
  server: RunningMatterServer,
  token: string,
  endpoint: string,
  args: Record<string, unknown>,
): Promise<{ status: number; body: any }> {
  const response = await fetch(`${server.url}/api/${endpoint}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ args }),
  })
  return { status: response.status, body: await response.json() as unknown }
}

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("matter-server repository docs loop", () => {
  it("parses --repo-root and --repo-id as a required pair with an absolute root", () => {
    expect(parseServerOptions(["--repo-root", "/tmp/matter", "--repo-id", "matter-v3"]).repos).toEqual([
      { repoId: "matter-v3", root: resolve("/tmp/matter") },
    ])
    expect(parseServerOptions([]).repos).toBeUndefined()
    expect(() => parseServerOptions(["--repo-root", "/tmp/matter"])).toThrow(/provided together/)
    expect(() => parseServerOptions(["--repo-id", "matter-v3"])).toThrow(/provided together/)
    expect(() => parseServerOptions(["--repo-root", "relative/repo", "--repo-id", "matter-v3"])).toThrow(/absolute path/)
    expect(() => parseServerOptions(["--repo-root", "/tmp/matter", "--repo-id", " "])).toThrow(/blank/)
  })

  it("runs the first tick at startup, writes repo rows without md, and is idempotent on the next tick", async () => {
    const seeded = seed()
    const root = makeCheckout()
    const logs: string[] = []
    const server = await serve(seeded, {
      repos: [{ repoId: "matter-v3", root }],
      repoDocs: { initialDelayMs: 0, intervalMs: 60_000, log: line => logs.push(line), warn: () => {} },
    })

    const rows = server.db.read(tx => tx.documents.listByRepo("WS-1", "matter-v3"))
    expect(rows).toHaveLength(4)
    expect(rows.every(row => row.source === "repo" && row.md === undefined && row.blocks === undefined)).toBe(true)
    expect(rows.find(row => row.repoPath === "docs/a.md")).toMatchObject({ title: "文档 A", status: "implemented" })
    expect(rows.find(row => row.repoPath === ".agents/notes/README.md")).toMatchObject({ docTier: "notes" })
    expect(rows.find(row => row.repoPath === ".agents/notes/proposed/architecture/2026-12-24-note.md")).toMatchObject({
      docTier: "notes/architecture", lifecycle: "proposed", status: "proposed",
    })
    expect(logs).toContain("repo-docs: matter-v3 4 candidates created=4 updated=0 moved=0 removed=0 unchanged=0")

    const a = rows.find(row => row.repoPath === "docs/a.md")!
    // Remote reference reads resolve the repo body through the configured checkout reader.
    const refsResponse = await fetch(`${server.url}/api/matterReferences/documentReferences`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${seeded.viewerToken}` },
      body: JSON.stringify({ args: { documentId: a.id } }),
    })
    expect(refsResponse.status).toBe(200)
    const refs = await refsResponse.json() as any
    expect(refs).toMatchObject({
      ok: true,
      value: { status: "ok", source: "repo", contentStatus: "ok" },
    })
    expect(refs.value.nodes.map((node: { kind: string }) => node.kind)).toEqual(["heading", "paragraph", "paragraph"])
    expect(refs.value.nodes[1].inline).toEqual([{ kind: "text", text: "正文独有标记 token-xyz。" }])
    expect(refs.value.outgoing).toEqual([expect.objectContaining({
      targetKind: "url", targetId: "https://example.com/a", status: "ok",
    })])
    // Candidate Markdown seeds the derived edge even though the row stores no body.
    const edges = server.db.read(tx => tx.edges.listBySource("WS-1", "document", a.id))
    expect(edges).toEqual([expect.objectContaining({
      targetKind: "url", targetId: "https://example.com/a", origin: "link", line: 5, locator: "5", ordinal: 0,
    })])
    // First-round side effects: activity rows credited to the service actor and title-only FTS entries.
    const activity = server.db.read(tx => tx.activity.listWorkspace("WS-1", { limit: 500 }))
    const createdActivity = activity.filter(row => row.entityKind === "document" && row.event === "document/created")
    expect(createdActivity).toHaveLength(4)
    expect(createdActivity.every(row => row.actorId === "repo-docs")).toBe(true)
    expect(server.db.read(tx => tx.search.search("文档 A")).map(hit => hit.entityId)).toContain(a.id)
    expect(server.db.read(tx => tx.search.search("token-xyz"))).toEqual([])

    const snapshot = () => server.db.read(tx => JSON.stringify({
      documents: tx.documents.listByRepo("WS-1", "matter-v3"),
      activity: tx.activity.listWorkspace("WS-1", { limit: 500 }),
      edges: tx.edges.list("WS-1"),
    }))
    const before = snapshot()
    const second = await trigger(server, seeded.ownerToken)
    expect(second.status).toBe(200)
    expect(second.body).toMatchObject({
      ok: true,
      value: { created: 0, updated: 0, moved: 0, removed: 0, unchanged: 4 },
    })
    expect(logs).toContain("repo-docs: matter-v3 4 candidates created=0 updated=0 moved=0 removed=0 unchanged=4")
    expect(snapshot()).toBe(before)
    expect(server.db.read(tx => tx.search.search("token-xyz"))).toEqual([])

    // A committed git rename is picked up on the next tick and keeps the same DOC id.
    git(root, ["mv", "docs/subsystems/b.md", "docs/subsystems/c.md"])
    git(root, ["commit", "-q", "-am", "rename b to c"])
    const moved = await trigger(server, seeded.ownerToken)
    expect(moved.status).toBe(200)
    expect(moved.body).toMatchObject({
      ok: true,
      value: { created: 0, updated: 0, moved: 1, removed: 0, unchanged: 3 },
    })
    const renamed = server.db.read(tx => tx.documents.listByRepo("WS-1", "matter-v3"))
    expect(renamed).toHaveLength(4)
    expect(renamed.find(row => row.repoPath === "docs/subsystems/c.md")?.id)
      .toBe(rows.find(row => row.repoPath === "docs/subsystems/b.md")?.id)
  })

  it("guards the manual sync endpoint with PAT role checks and 404 when repos are disabled", async () => {
    const seeded = seed()
    const root = makeCheckout()
    const server = await serve(seeded, {
      repos: [{ repoId: "matter-v3", root }],
      repoDocs: { initialDelayMs: 0, intervalMs: 60_000, log: () => {}, warn: () => {} },
    })
    const missing = await trigger(server, undefined)
    expect(missing.status).toBe(401)
    expect(missing.body).toMatchObject({ ok: false, error: { code: "identity/unauthorized" } })
    for (const token of [seeded.memberToken, seeded.viewerToken]) {
      const denied = await trigger(server, token)
      expect(denied.status).toBe(403)
      expect(denied.body).toMatchObject({ ok: false, error: { code: "forbidden" } })
    }
    for (const token of [seeded.ownerToken, seeded.adminToken]) {
      const allowed = await trigger(server, token)
      expect(allowed.status).toBe(200)
      expect(allowed.body).toMatchObject({ ok: true, value: { created: 0, unchanged: 4 } })
    }

    const disabledSeed = seed()
    const disabled = await serve(disabledSeed)
    const enabled = await trigger(disabled, disabledSeed.ownerToken)
    expect(enabled.status).toBe(404)
    expect(enabled.body).toMatchObject({ ok: false, error: { code: "repo_docs_not_enabled" } })
    const disabledMember = await trigger(disabled, disabledSeed.memberToken)
    expect(disabledMember.status).toBe(403)
  })

  it("refreshes the real file mtime when only disk mtime changes and exposes it through the document list", async () => {
    const seeded = seed()
    const root = makeCheckout()
    touch(root, "docs/a.md", 1_735_000_000_000)
    const server = await serve(seeded, {
      repos: [{ repoId: "matter-v3", root }],
      repoDocs: { initialDelayMs: 0, intervalMs: 60_000, log: () => {}, warn: () => {} },
    })

    const initial = await call(server, seeded.viewerToken, "matterDocuments/list", {})
    expect(initial.status).toBe(200)
    const listed = initial.body.value.find((entry: { repoPath?: string }) => entry.repoPath === "docs/a.md")
    expect(listed).toMatchObject({ source: "repo", repoModifiedAt: 1_735_000_000_000, updatedAt: 1_000 })

    touch(root, "docs/a.md", 1_735_000_500_000)
    const refreshed = await trigger(server, seeded.ownerToken)
    expect(refreshed.body).toMatchObject({ ok: true, value: { updated: 1, unchanged: 3 } })
    const afterTouch = await call(server, seeded.viewerToken, "matterDocuments/list", {})
    expect(afterTouch.body.value.find((entry: { repoPath?: string }) => entry.repoPath === "docs/a.md"))
      .toMatchObject({ repoModifiedAt: 1_735_000_500_000 })

    put(root, "docs/a.md", "# 文档 A 改\n\n新正文。\n")
    touch(root, "docs/a.md", 1_735_000_600_000)
    const changed = await trigger(server, seeded.ownerToken)
    expect(changed.body).toMatchObject({ ok: true, value: { updated: 1, unchanged: 3 } })
    const detailList = await call(server, seeded.viewerToken, "matterDocuments/list", {})
    const updated = detailList.body.value.find((entry: { repoPath?: string }) => entry.repoPath === "docs/a.md")
    expect(updated).toMatchObject({ repoModifiedAt: 1_735_000_600_000 })
    expect(updated.title).toBe("文档 A 改")
  })

  it("warns and still syncs when the configured root is not a git checkout", async () => {
    const seeded = seed()
    const dir = mkdtempSync(join(tmpdir(), "matter-repo-docs-nogit-"))
    dirs.push(dir)
    put(dir, "docs/plain.md", "# 普通目录\n\n仍然同步。\n")
    const warnings: string[] = []
    const server = await serve(seeded, {
      repos: [{ repoId: "matter-v3", root: dir }],
      repoDocs: { initialDelayMs: 0, intervalMs: 60_000, log: () => {}, warn: line => warnings.push(line) },
    })
    expect(warnings.some(line => line.includes("git unavailable"))).toBe(true)
    const rows = server.db.read(tx => tx.documents.listByRepo("WS-1", "matter-v3"))
    expect(rows.map(row => row.repoPath)).toEqual(["docs/plain.md"])
  })
})
