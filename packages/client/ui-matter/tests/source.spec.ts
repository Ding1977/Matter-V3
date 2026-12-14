import { describe, expect, it } from "vitest"
import { createMatterSource, type MatterIssuesNamespace } from "../src/client/source.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import type { IssueDetailDto } from "../src/client/contract/index.ts"

/** One Remote result wrapper matching the generated client. */
function ok<T>(value: T): { ok: true; value: T } {
  return { ok: true, value }
}

/** A namespace stub answering one list and one detail. */
function namespace(): MatterIssuesNamespace {
  const detail: IssueDetailDto = {
    issue: {
      id: "ISS-18",
      workspaceId: "default",
      title: "工单看板按状态分栏",
      status: "in_progress",
      issueType: "feature",
      priority: "p1",
      areas: [],
      labels: [],
      rev: 1,
      contentRev: 1,
      createdAt: 1,
      updatedAt: 1,
    },
    assignees: ["我"],
    links: [{ documentId: "DOC-3", role: "deliverable" }],
  }
  return {
    list: () => Promise.resolve(ok([detail.issue])),
    get: (issueId) => Promise.resolve(ok({ ...detail, issue: { ...detail.issue, id: issueId } })),
  }
}

describe("sample source", () => {
  it("lists sample items and reads one detail", async () => {
    const source = createSampleIssueSource()
    const list = await source.list()
    expect(list.length).toBeGreaterThan(0)
    expect(list.some((entry) => entry.id === "ISS-18")).toBe(true)
    const detail = await source.get("ISS-18")
    expect(detail.issue.id).toBe("ISS-18")
    expect(detail.assignees.length).toBeGreaterThan(0)
    expect(detail.links.length).toBeGreaterThan(0)
  })

  it("rejects a detail read for an unknown id", async () => {
    const source = createSampleIssueSource()
    await expect(source.get("ISS-missing")).rejects.toBeInstanceOf(Error)
  })
})

describe("createMatterSource", () => {
  it("returns the sample handle when there is no gateway", () => {
    const handle = createMatterSource({})
    expect(handle.kind).toBe("sample")
  })

  it("mounts the generated contribution and reads through the namespace", async () => {
    const mounted: unknown[] = []
    const ns = namespace()
    const handle = createMatterSource({
      remote: { $mount: (contribution) => { mounted.push(contribution); return Promise.resolve() } },
      get: (name) => (name === "remote.matterIssues" ? ns : undefined),
    })
    expect(handle.kind).toBe("remote")
    expect(mounted).toHaveLength(1)
    const list = await handle.source.list()
    expect(list).toHaveLength(1)
    const detail = await handle.source.get("ISS-18")
    expect(detail.issue.id).toBe("ISS-18")
  })

  it("throws the Remote error when a call fails", async () => {
    const failure = new Error("issue/not-found")
    const handle = createMatterSource({
      remote: { $mount: () => Promise.resolve() },
      get: () => ({
        list: () => Promise.resolve({ ok: false, error: failure }),
        get: () => Promise.resolve({ ok: false, error: failure }),
      }),
    })
    await expect(handle.source.list()).rejects.toBe(failure)
    await expect(handle.source.get("ISS-404")).rejects.toBe(failure)
  })

  it("reports a missing namespace after the mount settles", async () => {
    const handle = createMatterSource({
      remote: { $mount: () => Promise.resolve() },
      get: () => undefined,
    })
    await expect(handle.source.list()).rejects.toThrow(/namespace is unavailable/)
  })

  it("propagates a failed mount to the first read", async () => {
    const failure = new Error("mount failed")
    const handle = createMatterSource({
      remote: { $mount: () => Promise.reject(failure) },
      get: () => namespace(),
    })
    await expect(handle.source.list()).rejects.toBe(failure)
  })
})
