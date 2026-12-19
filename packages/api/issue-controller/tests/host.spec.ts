import { describe, expect, it } from "vitest"
import { runHostSmoke } from "../scripts/host-smoke.ts"

describe("matter host assembly", () => {
  it("mounts one context with three Remote namespaces and calls each of them", async () => {
    const report = await runHostSmoke()

    expect(report.namespaces).toEqual(["matterProjects", "matterIssues", "matterDocuments"])
    expect(report.project).toMatchObject({ id: "PRJ-1", key: "SMOKE", status: "planned", rev: 1 })
    expect(report.issue).toMatchObject({ id: "ISS-1", count: 1, status: "todo" })
    // PRJ-1 owns its auto-created empty overview DOC-1 plus the two smoke-created nodes.
    expect(report.documentTree).toMatchObject({ roots: 2, children: 1 })
    expect(report.documentTree.path).toMatch(/^\/DOC-2\/DOC-3$/)
    expect(report.gate.code).toBe("project/conflict")
  })
})
