import { describe, expect, it } from "vitest"

describe("@matter/tool-issue/host package export", () => {
  it("loads the host adapter by package name without depending on generated lib output", async () => {
    const host = await import("@matter/tool-issue/host")
    expect(host.name).toBe("matter-tool-issue")
    expect(host.inject).toEqual(["matterDb"])
    expect(typeof host.apply).toBe("function")
    expect(typeof host.createMatterIssueTool).toBe("function")
  })
})
