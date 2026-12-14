import { describe, expect, it } from "vitest"
import { apply, MATTER_DATA_SERVICE, type DataClientContext } from "../src/client/apply/index.ts"

/** One generated Remote outcome. */
function ok<T>(value: T): { ok: true; value: T } {
  return { ok: true, value }
}

/** A gateway stub that records mounts and exposes generated-like namespaces. */
function createContext() {
  const mounted: unknown[] = []
  const calls: { namespace: string; method: string; values: readonly unknown[] }[] = []
  const namespaces: Record<string, Record<string, (...values: readonly unknown[]) => Promise<unknown>>> = {
    "remote.matterIssues": {
      list: async () => { calls.push({ namespace: "issues", method: "list", values: [] }); return ok([{ id: "ISS-1" }]) },
      get: async (...values) => { calls.push({ namespace: "issues", method: "get", values }); return ok({ issue: { id: values[0] } }) },
      create: async (...values) => { calls.push({ namespace: "issues", method: "create", values }); return ok({ id: "ISS-2" }) },
      linkDocument: async (...values) => { calls.push({ namespace: "issues", method: "linkDocument", values }); return ok(undefined) },
    },
    "remote.matterProjects": {
      list: async () => ok([{ id: "PRJ-1", title: "Matter V3" }]),
    },
    "remote.matterDocuments": {
      list: async () => ok([{ id: "DOC-3", title: "工单看板" }]),
    },
  }
  const provided: { name?: string; value?: unknown } = {}
  const ctx: DataClientContext = {
    remote: {
      $mount: async (contribution) => { mounted.push(contribution); return () => undefined },
    },
    get: (name) => namespaces[name],
    provide: (name, value) => { provided.name = name; provided.value = value },
  }
  return { ctx, mounted, calls, namespaces, provided }
}

describe("client-data apply", () => {
  it("mounts the generated Matter Remote contributions and provides the cache", () => {
    const { ctx, mounted, provided } = createContext()
    const client = apply(ctx)
    expect(mounted).toHaveLength(3)
    expect(provided.name).toBe(MATTER_DATA_SERVICE)
    expect(provided.value).toBe(client)
  })

  it("forwards one named argument positionally and unwraps a successful result", async () => {
    const { ctx, calls } = createContext()
    const client = apply(ctx)
    await expect(client.read("matterIssues/get", { issueId: "ISS-7" })).resolves.toEqual({ issue: { id: "ISS-7" } })
    expect(calls).toContainEqual({ namespace: "issues", method: "get", values: ["ISS-7"] })
  })

  it("unwraps request-object methods and treats a void success as success", async () => {
    const { ctx, calls } = createContext()
    const client = apply(ctx)
    const request = { title: "新工单", issueType: "task" }
    await expect(client.write("matterIssues/create", { request })).resolves.toEqual({ id: "ISS-2" })
    await expect(client.write("matterIssues/linkDocument", { request: { issueId: "ISS-2" } })).resolves.toBeUndefined()
    expect(calls).toContainEqual({ namespace: "issues", method: "create", values: [request] })
  })

  it("keeps the Remote error code for routing", async () => {
    const { ctx, namespaces } = createContext()
    namespaces["remote.matterIssues"]!.get = async () => ({
      ok: false,
      error: { code: "issue/conflict", message: "stale revision" },
    })
    const client = apply(ctx)
    await expect(client.read("matterIssues/get", { issueId: "ISS-1" })).rejects.toMatchObject({ code: "issue/conflict" })
    expect(client.peek("matterIssues/get", { issueId: "ISS-1" })).toMatchObject({
      status: "error",
      error: { code: "issue/conflict", message: "stale revision" },
    })
  })

  it("fails reads when a Contribution mount fails", async () => {
    const failure = new Error("mount failed")
    const ctx: DataClientContext = {
      remote: { $mount: () => Promise.reject(failure) },
      get: () => undefined,
      provide: () => undefined,
    }
    const client = apply(ctx)
    await expect(client.read("matterIssues/list")).rejects.toBe(failure)
  })
})
