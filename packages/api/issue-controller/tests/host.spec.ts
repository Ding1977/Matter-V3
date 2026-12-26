import { describe, expect, it } from "vitest"
import { runHostSmoke } from "../scripts/host-smoke.ts"

describe("matter host assembly", () => {
  it("mounts one context with three Remote namespaces and calls each of them", async () => {
    const report = await runHostSmoke()

    expect(report.namespaces).toEqual(["matterProjects", "matterIssues", "matterDocuments"])
    expect(report.project).toMatchObject({ id: "PRJ-1", key: "SMOKE", status: "planned", rev: 1 })
    expect(report.issue).toMatchObject({ id: "ISS-1", count: 1, status: "todo" })
    // The document model is flat (v32): PRJ-1's auto-created overview DOC-1 and
    // the two smoke-created nodes are three roots with no nested children.
    expect(report.documentTree).toMatchObject({ roots: 3, children: 0, path: "" })
    expect(report.gate.code).toBe("project/conflict")
  })
})
