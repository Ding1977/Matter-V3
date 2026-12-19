import { describe, expect, it } from "vitest"
import { runHostSmoke } from "../scripts/host-smoke.ts"

describe("matter host assembly", () => {
  it("mounts one context with three Remote namespaces and calls each of them", async () => {
    const report = await runHostSmoke()

    expect(report.namespaces).toEqual(["matterProjects", "matterIssues", "matterDocuments"])
    expect(report.project).toMatchObject({ id: "PRJ-1", key: "SMOKE", status: "planned", rev: 1 })
    expect(report.issue).toMatchObject({ id: "ISS-1", count: 1, status: "backlog" })
    expect(report.documentTree).toMatchObject({ roots: 1, children: 1 })
    expect(report.documentTree.path).toMatch(/^\/DOC-1\/DOC-2$/)
    expect(report.gate.code).toBe("project/conflict")
  })
})
