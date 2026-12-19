import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { createIssue, setAssignees, updateIssue } from "@matter/issue"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, MatterDb } from "@matter/storage"
import {
  ANCHOR_START,
  bodyWithAnchor,
  createGhCliClient,
  fromRaw,
  linkOfIssue,
  labelsOf,
  pollInbound,
  project,
  projectionHash,
  remoteHashOf,
  stateOf,
  stripAnchor,
  syncOutbound,
  type GitHubClient,
  type GitHubRepoSettings,
  type RemoteIssue,
  type RemoteIssueInput,
} from "../src/index.ts"

const dirs: string[] = []
const actor: ActorContext = { kind: "owner", actorId: "USR-1", workspaceId: "WS-1" }

/** Resolve one repo key for a fake store. */
function repoKey(repo: GitHubRepoSettings): string {
  return `${repo.owner}/${repo.name}`
}

/**
 * In-memory GitHub whose stores are keyed by repository: syncing to two repos
 * lands in two places, which is how "the repo is configuration" is observed.
 */
function createFakeGitHub(): {
  readonly client: GitHubClient
  readonly store: Map<string, Map<number, RemoteIssue>>
  readonly calls: { readonly method: string; readonly repo: string }[]
} {
  const store = new Map<string, Map<number, RemoteIssue>>()
  const calls: { readonly method: string; readonly repo: string }[] = []
  let nextNumber = 1
  let clock = 1_000

  const bucket = (repo: GitHubRepoSettings): Map<number, RemoteIssue> => {
    const key = repoKey(repo)
    let map = store.get(key)
    if (map === undefined) {
      map = new Map()
      store.set(key, map)
    }
    return map
  }

  const stamp = (): string => new Date(clock++).toISOString()

  const client: GitHubClient = {
    async createIssue(repo, input: RemoteIssueInput) {
      calls.push({ method: "create", repo: repoKey(repo) })
      const number = nextNumber++
      const issue: RemoteIssue = {
        number,
        url: `https://github.com/${repoKey(repo)}/issues/${String(number)}`,
        title: input.title,
        body: input.body,
        labels: [...input.labels],
        assignees: [...input.assignees],
        state: input.state,
        ...(input.stateReason === undefined ? {} : { stateReason: input.stateReason }),
        updatedAt: stamp(),
      }
      bucket(repo).set(number, issue)
      return issue
    },
    async updateIssue(repo, number, input) {
      calls.push({ method: "update", repo: repoKey(repo) })
      const issue: RemoteIssue = {
        number,
        url: `https://github.com/${repoKey(repo)}/issues/${String(number)}`,
        title: input.title,
        body: input.body,
        labels: [...input.labels],
        assignees: [...input.assignees],
        state: input.state,
        ...(input.stateReason === undefined ? {} : { stateReason: input.stateReason }),
        updatedAt: stamp(),
      }
      bucket(repo).set(number, issue)
      return issue
    },
    async getIssue(repo, number) {
      return bucket(repo).get(number)
    },
    async listIssues(repo) {
      calls.push({ method: "list", repo: repoKey(repo) })
      return [...bucket(repo).values()]
    },
  }
  return { client, store, calls }
}

/**
 * Open a database with identity bindings and one issue.
 * @returns the handle.
 */
function host(): {
  readonly db: MatterDb
  readonly seed: () => { readonly issueId: string; readonly otherId: string }
} {
  const dir = mkdtempSync(join(tmpdir(), "matter-sync-github-"))
  dirs.push(dir)
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
  return {
    db,
    seed() {
      db.transaction((tx) => {
        tx.externalIdentities.upsert({ memberId: "USR-2", provider: "github", externalId: "42", login: "bob", verifiedAt: 1 })
      })
      const first = createIssue(db, actor, {
        requestId: "r1",
        title: "首个工单",
        issueType: "task",
        priority: "p1",
        areas: ["api"],
        labels: ["docs"],
        assignees: ["USR-2", "USR-3"],
      })
      const second = createIssue(db, actor, { requestId: "r2", title: "第二个", issueType: "bug" })
      return { issueId: first.id, otherId: second.id }
    },
  }
}

const REPO: GitHubRepoSettings = { owner: "acme", name: "mirror" }

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("projection", () => {
  it("maps Matter statuses to the GitHub state pair", () => {
    expect(stateOf("done")).toEqual({ state: "closed", stateReason: "completed" })
    expect(stateOf("canceled")).toEqual({ state: "closed", stateReason: "not_planned" })
    expect(stateOf("duplicate")).toEqual({ state: "closed", stateReason: "duplicate" })
    expect(stateOf("in_progress")).toEqual({ state: "open" })
  })

  it("builds issue-type, area, priority and free labels from existing GitHub labels", () => {
    const labels = labelsOf({
      id: "ISS-1", workspaceId: "WS-1", title: "t", status: "todo", issueType: "task",
      kind: "feature", priority: "p1", areas: ["api", "ui"], labels: ["docs"], sortKey: "1",
      createdBy: "USR-1", rev: 1, contentRev: 1, createdAt: 0, updatedAt: 0,
    })
    expect(labels).toEqual(["area/api", "area/ui", "docs", "priority/p1", "task"])
    expect(labelsOf({
      id: "ISS-2", workspaceId: "WS-1", title: "t", status: "todo", issueType: "feature",
      areas: [], labels: [], sortKey: "2", createdBy: "USR-1", rev: 1, contentRev: 1,
      createdAt: 0, updatedAt: 0, priority: "none",
    })).toEqual(["enhancement"])
  })

  it("appends one anchor block and strips it again", () => {
    const body = bodyWithAnchor("正文", ["USR-2", "USR-3"])
    expect(body).toContain(ANCHOR_START)
    expect(body).toContain("Matter assignees: USR-2, USR-3")
    expect(stripAnchor(body)).toBe("正文")
    expect(bodyWithAnchor(body, ["USR-2"])).toContain("Matter assignees: USR-2")
    expect(bodyWithAnchor(body, ["USR-2"])).not.toContain("USR-3")
  })

  it("hashes the projection independent of anchor whitespace", () => {
    const a = projectionHash({ title: "t", body: "b", labels: ["x"], assignees: ["a"], state: "open" })
    const b = projectionHash({ title: "t", body: "b\n\n", labels: ["x", "x"], assignees: ["a", "a"], state: "open" })
    expect(a).toBe(b)
  })

  it("produces a hash that round-trips through a remote snapshot", () => {
    const issue = {
      id: "ISS-1", workspaceId: "WS-1", title: "t", status: "todo", issueType: "task",
      areas: [], labels: [], sortKey: "1", createdBy: "USR-1", rev: 1, contentRev: 1,
      createdAt: 0, updatedAt: 0, md: "正文",
    }
    const { input, hash } = project(issue, ["USR-2"], () => "bob")
    const remote: RemoteIssue = {
      number: 1, url: "u", title: input.title, body: input.body, labels: [...input.labels],
      assignees: [...input.assignees], state: input.state, updatedAt: "2026-01-01T00:00:00.000Z",
    }
    expect(remoteHashOf(remote)).toBe(hash)
  })
})

describe("outbound sync", () => {
  it("creates the mirror, fills the link, and skips an unchanged second run", async () => {
    const { db, seed } = host()
    const { issueId } = seed()
    const fake = createFakeGitHub()
    const options = { db, workspaceId: "WS-1", repo: REPO, client: fake.client, now: () => 5_000 }

    const first = await syncOutbound(options)
    expect(first).toMatchObject({ created: 2, updated: 0, skipped: 0, next: 2 })
    const link = linkOfIssue({ db, workspaceId: "WS-1" }, issueId)
    expect(link?.number).toBe(1)
    expect(link?.url).toBe("https://github.com/acme/mirror/issues/1")

    // Re-run from the returned cursor with a same-title update: projection unchanged → skipped.
    updateIssue(db, actor, { issueId, baseRev: 1, patch: { title: "首个工单" } })
    const second = await syncOutbound(options, { since: first.next })
    expect(second.created).toBe(0)
    expect(second.updated).toBe(0)
    expect(second.skipped).toBe(1)
    db.close()
  })

  it("updates the same issue when a field changes", async () => {
    const { db, seed } = host()
    const { issueId } = seed()
    const fake = createFakeGitHub()
    const options = { db, workspaceId: "WS-1", repo: REPO, client: fake.client, now: () => 5_000 }

    const first = await syncOutbound(options)
    const detail = db.read((tx) => tx.issues.get(issueId))
    updateIssue(db, actor, { issueId, baseRev: detail?.rev ?? 1, patch: { title: "改名后" } })
    const second = await syncOutbound(options, { since: first.next })
    expect(second.updated).toBe(1)
    expect(second.created).toBe(0)
    expect([...fake.store.get("acme/mirror")?.values() ?? []].some((issue) => issue.title === "改名后")).toBe(true)
    expect(fake.store.get("acme/mirror")?.size).toBe(2)
    db.close()
  })

  it("projects bound assignees natively and lists everyone in the anchor block", async () => {
    const { db, seed } = host()
    const { issueId } = seed()
    const fake = createFakeGitHub()
    await syncOutbound({ db, workspaceId: "WS-1", repo: REPO, client: fake.client, now: () => 5_000 })
    const link = linkOfIssue({ db, workspaceId: "WS-1" }, issueId)
    const issue = link === undefined ? undefined : [...(fake.store.get("acme/mirror")?.values() ?? [])].find((item) => item.number === link.number)
    // USR-2 is bound to @bob; USR-3 is not bound and still owns the work in Matter.
    expect(issue?.assignees).toEqual(["bob"])
    expect(issue?.body).toContain("Matter assignees: USR-2, USR-3")
    db.close()
  })

  it("does not hard-code the repository: a different config lands elsewhere", async () => {
    const { db, seed } = host()
    seed()
    const fake = createFakeGitHub()
    await syncOutbound({ db, workspaceId: "WS-1", repo: { owner: "acme", name: "mirror" }, client: fake.client, now: () => 5_000 })
    // Fresh workspace so both runs push the same issues to two different repos.
    const otherDir = mkdtempSync(join(tmpdir(), "matter-sync-other-"))
    dirs.push(otherDir)
    const other = openMatterDb({ file: join(otherDir, "m.sqlite"), workspaceId: "WS-1" })
    other.transaction((tx) => { tx.externalIdentities.upsert({ memberId: "USR-2", provider: "github", externalId: "42", login: "bob", verifiedAt: 1 }) })
    createIssue(other, actor, { requestId: "o1", title: "另一端", issueType: "task" })
    await syncOutbound({ db: other, workspaceId: "WS-1", repo: { owner: "other", name: "destination" }, client: fake.client, now: () => 5_000 })
    expect(fake.store.has("acme/mirror")).toBe(true)
    expect(fake.store.has("other/destination")).toBe(true)
    expect(fake.calls.map((call) => call.repo)).toContain("other/destination")
    db.close()
    other.close()
  })
})

describe("inbound poll", () => {
  it("treats our own write as an echo: no conflict, no activity", async () => {
    const { db, seed } = host()
    seed()
    const fake = createFakeGitHub()
    const options = { db, workspaceId: "WS-1", repo: REPO, client: fake.client, now: () => 5_000 }
    await syncOutbound(options)
    const before = db.read((tx) => tx.activity.list("issue", "ISS-1", 100).length)

    const report = await pollInbound(options)
    expect(report).toMatchObject({ echoes: 2, conflicts: 0, imported: 0 })
    const after = db.read((tx) => tx.activity.list("issue", "ISS-1", 100).length)
    expect(after).toBe(before)
    db.close()
  })

  it("records one conflict per external edit and leaves Matter fields alone", async () => {
    const { db, seed } = host()
    const { issueId } = seed()
    const fake = createFakeGitHub()
    const options = { db, workspaceId: "WS-1", repo: REPO, client: fake.client, now: () => 5_000 }
    await syncOutbound(options)

    // Someone edits the issue in GitHub.
    const bucket = fake.store.get("acme/mirror")
    const current = bucket?.get(1)
    bucket?.set(1, { ...(current as RemoteIssue), title: "GitHub 上改的", updatedAt: "2026-01-02T00:00:00.000Z" })

    const first = await pollInbound(options)
    expect(first.conflicts).toBe(1)
    // Matter is the source of truth: the local title did not change.
    expect(db.read((tx) => tx.issues.get(issueId))?.title).toBe("首个工单")
    const conflicts = db.read((tx) => tx.activity.list("issue", issueId, 100).filter((row) => row.event === "issue/external-conflict"))
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0]?.payload).toMatchObject({ number: 1, remoteTitle: "GitHub 上改的" })

    // Polling again at the same remote revision does not append a second conflict.
    const second = await pollInbound(options)
    expect(second.conflicts).toBe(0)
    db.close()
  })

  it("imports a remote issue with no link once, and outbound then skips it", async () => {
    const { db, seed } = host()
    seed()
    const fake = createFakeGitHub()
    const options = { db, workspaceId: "WS-1", repo: REPO, client: fake.client, now: () => 5_000 }
    await syncOutbound(options)
    fake.store.get("acme/mirror")?.set(99, {
      number: 99, url: "https://github.com/acme/mirror/issues/99", title: "外部新建", body: "外部正文",
      labels: ["enhancement", "area/ui", "priority/p2", "docs"], assignees: [], state: "closed",
      stateReason: "completed", updatedAt: "2026-01-03T00:00:00.000Z",
    })
    const first = await pollInbound(options)
    expect(first.imported).toBe(1)

    // The imported work item carries the parsed fields and owns the link.
    const imported = db.read((tx) => tx.issues.list("WS-1")).find((issue) => issue.title === "外部新建")
    expect(imported).toBeDefined()
    expect(imported).toMatchObject({ issueType: "feature", areas: ["ui"], priority: "p2", labels: ["docs"], status: "done" })
    expect(imported?.md).toBe("外部正文")
    expect(linkOfIssue({ db, workspaceId: "WS-1" }, imported?.id ?? "")?.number).toBe(99)

    // A second poll is an echo, not another import.
    const second = await pollInbound(options)
    expect(second.imported).toBe(0)
    expect(second.echoes).toBe(3)

    // The import emitted issue/created; outbound finds the link already in sync and skips it.
    const push = await syncOutbound(options, { since: 2 })
    expect(push.created).toBe(0)
    expect(push.updated).toBe(0)
    expect(push.skipped).toBe(1)
    db.close()
  })

  it("keeps an imported legacy-label issue an echo after a remote update, then converges it on outbound", async () => {
    const { db } = host()
    const fake = createFakeGitHub()
    const options = { db, workspaceId: "WS-1", repo: REPO, client: fake.client, now: () => 5_000 }
    const original: RemoteIssue = {
      number: 21, url: "https://github.com/acme/mirror/issues/21", title: "旧标签导入", body: "旧正文",
      labels: ["kind/feature", "p2", "area/ui", "docs"], assignees: [], state: "open",
      updatedAt: "2026-01-03T00:00:00.000Z",
    }
    const bucket = new Map<number, RemoteIssue>([[21, original]])
    fake.store.set("acme/mirror", bucket)

    const first = await pollInbound(options)
    expect(first).toMatchObject({ scanned: 1, echoes: 0, conflicts: 0, imported: 1 })
    const imported = db.read((tx) => tx.issues.list("WS-1").find((issue) => issue.title === "旧标签导入"))
    expect(imported).toMatchObject({
      issueType: "task", kind: "feature", priority: "p2", areas: ["ui"], labels: ["docs"],
      status: "todo", md: "旧正文",
    })
    const issueId = imported?.id ?? ""
    const linkOf = () => db.read((tx) => tx.externalLinks.findByEntity("WS-1", "issue", issueId, "github", "issue"))
    expect(issueId).not.toBe("")
    expect(linkOf()?.syncHash).toBe(remoteHashOf(original))
    expect(bucket.get(21)?.labels).toEqual(original.labels)

    // Comments or other remote edits bump updatedAt without changing the labels we echo.
    bucket.set(21, { ...original, updatedAt: "2026-01-04T00:00:00.000Z" })
    const second = await pollInbound(options)
    expect(second).toMatchObject({ scanned: 1, echoes: 1, conflicts: 0, imported: 0 })
    expect(db.read((tx) => tx.issues.list("WS-1"))).toHaveLength(1)
    const conflicts = db.read((tx) => tx.activity.list("issue", issueId, 100)
      .filter((row) => row.event === "issue/external-conflict"))
    expect(conflicts).toHaveLength(0)

    // The local projection uses canonical labels, so the next outbound replaces the legacy ones.
    const push = await syncOutbound(options)
    expect(push).toMatchObject({ created: 0, updated: 1, skipped: 0 })
    const converged = bucket.get(21)
    expect(converged?.labels).toEqual(["area/ui", "docs", "priority/p2", "task"])
    expect(linkOf()?.syncHash).toBe(remoteHashOf(converged as RemoteIssue))

    bucket.set(21, { ...(converged as RemoteIssue), updatedAt: "2026-01-05T00:00:00.000Z" })
    const third = await pollInbound(options)
    expect(third).toMatchObject({ scanned: 1, echoes: 1, conflicts: 0, imported: 0 })
    db.close()
  })

  it("keeps an imported issue without a type label an echo after a remote update, and adds task on outbound", async () => {
    const { db } = host()
    const fake = createFakeGitHub()
    const options = { db, workspaceId: "WS-1", repo: REPO, client: fake.client, now: () => 5_000 }
    const original: RemoteIssue = {
      number: 32, url: "https://github.com/acme/mirror/issues/32", title: "无类型导入", body: "无类型正文",
      labels: ["area/api", "docs"], assignees: [], state: "open", updatedAt: "2026-01-03T00:00:00.000Z",
    }
    const bucket = new Map<number, RemoteIssue>([[32, original]])
    fake.store.set("acme/mirror", bucket)

    const first = await pollInbound(options)
    expect(first).toMatchObject({ scanned: 1, echoes: 0, conflicts: 0, imported: 1 })
    const imported = db.read((tx) => tx.issues.list("WS-1").find((issue) => issue.title === "无类型导入"))
    expect(imported).toMatchObject({
      issueType: "task", areas: ["api"], labels: ["docs"], status: "todo", md: "无类型正文",
    })
    expect(imported?.kind).toBeUndefined()
    expect(imported?.priority).toBeUndefined()
    const issueId = imported?.id ?? ""
    const linkOf = () => db.read((tx) => tx.externalLinks.findByEntity("WS-1", "issue", issueId, "github", "issue"))
    expect(issueId).not.toBe("")
    expect(linkOf()?.syncHash).toBe(remoteHashOf(original))

    bucket.set(32, { ...original, updatedAt: "2026-01-04T00:00:00.000Z" })
    const second = await pollInbound(options)
    expect(second).toMatchObject({ scanned: 1, echoes: 1, conflicts: 0, imported: 0 })
    expect(db.read((tx) => tx.activity.list("issue", issueId, 100)
      .filter((row) => row.event === "issue/external-conflict"))).toHaveLength(0)

    const push = await syncOutbound(options)
    expect(push).toMatchObject({ created: 0, updated: 1, skipped: 0 })
    const converged = bucket.get(32)
    expect(converged?.labels).toEqual(["area/api", "docs", "task"])
    expect(linkOf()?.syncHash).toBe(remoteHashOf(converged as RemoteIssue))

    bucket.set(32, { ...(converged as RemoteIssue), updatedAt: "2026-01-05T00:00:00.000Z" })
    const third = await pollInbound(options)
    expect(third).toMatchObject({ scanned: 1, echoes: 1, conflicts: 0, imported: 0 })
    db.close()
  })
})

describe("gh CLI client mapping", () => {
  it("maps a raw GitHub issue payload", () => {
    const issue = fromRaw({
      number: 7,
      html_url: "https://github.com/acme/mirror/issues/7",
      title: "t",
      body: null,
      state: "closed",
      state_reason: "completed",
      labels: [{ name: "priority/p1" }, "docs"],
      assignees: [{ login: "bob" }],
      updated_at: "2026-01-01T00:00:00.000Z",
    })
    expect(issue).toEqual({
      number: 7,
      url: "https://github.com/acme/mirror/issues/7",
      title: "t",
      body: "",
      labels: ["priority/p1", "docs"],
      assignees: ["bob"],
      state: "closed",
      stateReason: "completed",
      updatedAt: "2026-01-01T00:00:00.000Z",
    })
  })

  it("exposes a client factory whose command is configurable", () => {
    const client = createGhCliClient({ command: "/nonexistent/gh-for-test" })
    expect(typeof client.createIssue).toBe("function")
    expect(typeof client.listIssues).toBe("function")
  })
})

describe("sync loop and host plugin", () => {
  it("runs outbound then inbound on one tick and remembers the cursor", async () => {
    const { db, seed } = host()
    seed()
    const fake = createFakeGitHub()
    const { createSyncLoop } = await import("../src/index.ts")
    const loop = createSyncLoop({ db, workspaceId: "WS-1", repo: REPO, client: fake.client, now: () => 5_000 })
    const first = await loop.runOnce()
    expect(first.outbound.created).toBe(2)
    expect(first.inbound.echoes).toBe(2)
    // Second tick: nothing new, everything is echo.
    const second = await loop.runOnce()
    expect(second.outbound.created).toBe(0)
    expect(second.outbound.updated).toBe(0)
    expect(second.inbound.echoes).toBe(2)
    db.close()
  })

  it("starts and stops the timer", async () => {
    const { db, seed } = host()
    seed()
    const fake = createFakeGitHub()
    const { createSyncLoop } = await import("../src/index.ts")
    const loop = createSyncLoop({
      db, workspaceId: "WS-1", repo: REPO, client: fake.client, pollIntervalMs: 10, now: () => 5_000,
    })
    loop.start()
    await new Promise((resolve) => setTimeout(resolve, 50))
    loop.stop()
    expect(fake.calls.length).toBeGreaterThan(0)
    const afterStop = fake.calls.length
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(fake.calls.length).toBe(afterStop)
    db.close()
  })

  it("refuses to start without a configured repository", async () => {
    const { apply, requireRepo } = await import("../src/host.ts")
    expect(() => requireRepo({})).toThrow(/config\.repo\.owner/)
    expect(() => requireRepo({ repo: { owner: "acme", name: " " } })).toThrow(/config\.repo\.owner/)
    expect(requireRepo({ repo: { owner: " acme ", name: " mirror " } })).toEqual({ owner: "acme", name: "mirror" })
    // apply with no repo fails before touching the context.
    expect(() => apply({} as never, {})).toThrow(/config\.repo/)
  })

  it("publishes the loop from a real Cordis context and stops on unload", async () => {
    const { Context } = await import("@deepseek-ai/cordis")
    const { apply } = await import("../src/host.ts")
    const { db, seed } = host()
    seed()
    const fake = createFakeGitHub()
    const ctx = new Context()
    ctx.provide("matterDb", db)
    apply(ctx, {
      repo: REPO, workspaceId: "WS-1", client: fake.client, pollIntervalMs: 5, now: () => 5_000,
    })
    // `apply` starts polling immediately; wait for the first tick to reach the client.
    const deadline = Date.now() + 1_000
    while (Date.now() < deadline && fake.calls.length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    expect(fake.calls.length).toBeGreaterThan(0)
    await ctx.fiber.dispose()
    const afterDispose = fake.calls.length
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(fake.calls.length).toBe(afterDispose)
    db.close()
  })
})
