import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Context } from "@deepseek-ai/cordis"
import { afterEach, describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import type { MatterDb } from "@matter/storage"
import {
  listPullRequests,
  projectPullRequest,
  pullRequestKey,
  pullRequestsForIssue,
  syncPullRequests,
  type PullRequestSnapshot,
} from "../src/index.ts"
import type { ForgeServiceLike, ForgeSweepReport } from "../src/forge-host.ts"

const dirs: string[] = []

/**
 * Open a fresh database.
 * @returns the handle.
 */
function host(): MatterDb {
  const dir = mkdtempSync(join(tmpdir(), "matter-pr-projection-"))
  dirs.push(dir)
  return openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
}

/**
 * One forge-shaped PR snapshot.
 * @param overrides - top-level fields to change.
 * @returns the snapshot.
 */
function snapshot(overrides: Partial<PullRequestSnapshot> = {}): PullRequestSnapshot {
  return {
    ref: {
      repository: { forge: "github", host: "github.com", owner: "acme", name: "mirror" },
      number: 12,
    },
    url: "https://github.com/acme/mirror/pull/12",
    title: "实现 PR 投影",
    state: "open",
    draft: false,
    author: "bob",
    headSha: "abc123",
    headBranch: "feature/pr-12",
    baseBranch: "main",
    additions: 120,
    deletions: 8,
    mergeability: "mergeable",
    mergeReady: false,
    reviewDecision: "review-required",
    checksRollup: "pending",
    checks: [{ name: "gates", state: "pending", url: "https://github.com/acme/mirror/runs/1" }],
    unresolvedThreads: 1,
    closingIssues: [{ number: 42 }],
    updatedAt: "2026-12-15T10:00:00.000Z",
    ...overrides,
  }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("pull request projection", () => {
  it("creates one external_link row with the snapshot state", () => {
    const db = host()
    const result = projectPullRequest({ db, workspaceId: "WS-1", now: () => 1_000 }, snapshot())
    expect(result).toEqual({ status: "created", id: "XL-PR-acme/mirror#12", key: pullRequestKey("acme", "mirror", 12) })

    const row = db.read((tx) => tx.externalLinks.findByEntity("WS-1", "pull_request", "acme/mirror#12", "github", "pr"))
    expect(row).toMatchObject({
      entityKind: "pull_request",
      kind: "pr",
      externalId: "acme/mirror#12",
      url: "https://github.com/acme/mirror/pull/12",
      syncHash: expect.any(String) as unknown,
      externalUpdatedAt: Date.parse("2026-12-15T10:00:00.000Z"),
    })
    expect(row?.state).toMatchObject({
      number: 12,
      state: "open",
      draft: false,
      checksRollup: "pending",
      reviewDecision: "review-required",
      mergeability: "mergeable",
      additions: 120,
      deletions: 8,
      unresolvedThreads: 1,
      closingIssues: [42],
    })
    db.close()
  })

  it("is idempotent for an identical snapshot and updates when state changes", () => {
    const db = host()
    const options = { db, workspaceId: "WS-1", now: () => 1_000 }
    projectPullRequest(options, snapshot())
    expect(projectPullRequest(options, snapshot()).status).toBe("unchanged")

    const updated = projectPullRequest(options, snapshot({
      checksRollup: "success",
      reviewDecision: "approved",
      mergeReady: true,
      state: "merged",
      updatedAt: "2026-12-15T11:00:00.000Z",
    }))
    expect(updated.status).toBe("updated")
    const row = db.read((tx) => tx.externalLinks.findByEntity("WS-1", "pull_request", "acme/mirror#12", "github", "pr"))
    expect(row?.state).toMatchObject({ checksRollup: "success", reviewDecision: "approved", state: "merged" })
    expect(db.read((tx) => tx.externalLinks.list("WS-1", "github", "pr"))).toHaveLength(1)
    db.close()
  })

  it("projects a batch and reports counts", () => {
    const db = host()
    const options = { db, workspaceId: "WS-1", now: () => 1_000 }
    const report = syncPullRequests(options, [
      snapshot(),
      snapshot({ ref: { ...snapshot().ref, number: 13 }, title: "第二个 PR" }),
    ])
    expect(report).toEqual({ created: 2, updated: 0, unchanged: 0 })
    expect(syncPullRequests(options, [snapshot()])).toEqual({ created: 0, updated: 0, unchanged: 1 })
    expect(listPullRequests(options)).toHaveLength(2)
    db.close()
  })

  it("finds pull requests that close one Matter issue", () => {
    const db = host()
    db.transaction((tx) => {
      tx.externalLinks.insert({
        id: "XL-ISS-1-github",
        workspaceId: "WS-1",
        entityKind: "issue",
        entityId: "ISS-1",
        provider: "github",
        kind: "issue",
        externalId: "42",
        url: "https://github.com/acme/mirror/issues/42",
        syncHash: "h",
        externalUpdatedAt: 1,
        syncedAt: 1,
        createdAt: 1,
      })
    })
    const options = { db, workspaceId: "WS-1", now: () => 1_000 }
    syncPullRequests(options, [snapshot(), snapshot({ ref: { ...snapshot().ref, number: 13 }, closingIssues: [{ number: 99 }] })])

    const found = pullRequestsForIssue(options, "ISS-1")
    expect(found).toHaveLength(1)
    expect(found[0]?.number).toBe(12)
    expect(pullRequestsForIssue(options, "ISS-2")).toEqual([])
    db.close()
  })
})

describe("forge bridge", () => {
  /**
   * Fake forge that lists one change request and serves its snapshot.
   * @param snapshotValue - snapshot to return from fetchChecks.
   * @returns fake forge and call record.
   */
  function fakeForge(snapshotValue: PullRequestSnapshot): { readonly forge: ForgeServiceLike; readonly calls: string[] } {
    const calls: string[] = []
    return {
      calls,
      forge: {
        async listForViewer(_forge, query) {
          calls.push(`list:${query.repository?.owner ?? ""}/${query.repository?.name ?? ""}:${query.state}`)
          return { items: [{ ref: snapshotValue.ref }] }
        },
        async fetchChecks(ref) {
          calls.push(`fetch:${String(ref.number)}`)
          return snapshotValue
        },
      },
    }
  }

  it("lists through the forge and projects each snapshot", async () => {
    const db = host()
    const { syncForgePullRequests } = await import("../src/forge-host.ts")
    const fake = fakeForge(snapshot())
    const report = await syncForgePullRequests(fake.forge, {
      db, workspaceId: "WS-1", repo: { owner: "acme", name: "mirror" }, now: () => 1_000,
    })
    expect(report).toEqual({ created: 1, updated: 0, unchanged: 0, listed: 1, failures: 0 })
    expect(fake.calls).toEqual(["list:acme/mirror:open", "fetch:12"])
    expect(listPullRequests({ db, workspaceId: "WS-1" })).toHaveLength(1)
    db.close()
  })

  it("counts forge failures instead of throwing", async () => {
    const db = host()
    const { syncForgePullRequests } = await import("../src/forge-host.ts")
    const forge: ForgeServiceLike = {
      async listForViewer() { return { items: [{ ref: snapshot().ref }] } },
      async fetchChecks() { return { code: "rate-limited" } },
    }
    const report = await syncForgePullRequests(forge, { db, workspaceId: "WS-1", repo: { owner: "acme", name: "mirror" } })
    expect(report).toMatchObject({ listed: 1, failures: 1, created: 0 })
    db.close()
  })

  it("mounts from a Cordis context and stops on dispose", async () => {
    const { apply, requireForgeRepo } = await import("../src/forge-host.ts")
    const db = host()
    const fake = fakeForge(snapshot())
    const ctx = new Context()
    ctx.provide("matterDb", db)
    ctx.provide("forge", fake.forge)
    expect(() => requireForgeRepo({})).toThrow(/config\.repo\.owner/)
    const mounted = apply(ctx, { repo: { owner: "acme", name: "mirror" }, workspaceId: "WS-1", pollIntervalMs: 5, now: () => 1_000 })
    const report: ForgeSweepReport = await mounted.sweep()
    expect(report.failures).toBe(0)
    expect(report.listed).toBe(1)
    expect(listPullRequests({ db, workspaceId: "WS-1" })).toHaveLength(1)
    await ctx.fiber.dispose()
    expect(requireForgeRepo({ repo: { owner: " acme ", name: " mirror " } })).toEqual({ owner: "acme", name: "mirror" })
    db.close()
  })
})
