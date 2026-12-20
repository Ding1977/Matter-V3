import { describe, expect, it } from "vitest"
import { apply, MATTER_DATA_SERVICE, type DataClientContext, type RemoteGateway } from "../src/client/apply/index.ts"
import type { MatterClient } from "../src/client/contract/index.ts"

interface Call {
  readonly method: string
  readonly args: readonly unknown[]
}

/**
 * Build a fake mounted Remote namespace and record each method invocation.
 * @param methods - method names mapped to their synchronous return value.
 * @param calls - call log to append to.
 * @returns namespace object.
 */
function fakeNamespace(methods: Readonly<Record<string, unknown>>, calls: Call[]): Record<string, unknown> {
  const namespace: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(methods)) {
    namespace[name] = (...args: readonly unknown[]): Promise<unknown> => {
      calls.push({ method: name, args })
      return Promise.resolve(value)
    }
  }
  return namespace
}

/** Publish a cache over a fake gateway and return it. */
function published(gateway: RemoteGateway, get?: (name: string) => unknown): {
  readonly client: MatterClient
  readonly provided: Array<{ readonly name: string; readonly value: MatterClient }>
} {
  const provided: Array<{ readonly name: string; readonly value: MatterClient }> = []
  const ctx: DataClientContext = {
    remote: gateway,
    ...(get === undefined ? {} : { get }),
    provide: (name, value) => { provided.push({ name, value }) },
  }
  return { client: apply(ctx), provided }
}

describe("client-data apply", () => {
  it("prefers the legacy call entry when the gateway has one", async () => {
    const calls: Array<{ readonly method: string; readonly args?: Readonly<Record<string, unknown>> }> = []
    const { client, provided } = published({
      call: (method, args) => {
        calls.push(args === undefined ? { method } : { method, args })
        return Promise.resolve([{ id: "ISS-1" }])
      },
    })
    expect(await client.read("matterIssues/list")).toEqual([{ id: "ISS-1" }])
    expect(calls).toEqual([{ method: "matterIssues/list" }])
    expect(provided).toHaveLength(1)
    expect(provided[0]?.name).toBe(MATTER_DATA_SERVICE)
    expect(provided[0]?.value).toBe(client)
  })

  it("calls mounted Remote namespaces and unwraps generated result envelopes", async () => {
    const calls: Call[] = []
    const issues = fakeNamespace({
      list: { ok: true, value: [{ id: "ISS-1" }] },
      get: { ok: true, value: { issue: { id: "ISS-1" } } },
    }, calls)
    const { client } = published({ matterIssues: issues })

    expect(await client.read("matterIssues/list")).toEqual([{ id: "ISS-1" }])
    expect(await client.read("matterIssues/get", { issueId: "ISS-1" })).toEqual({ issue: { id: "ISS-1" } })
    expect(calls).toEqual([
      { method: "list", args: [] },
      { method: "get", args: ["ISS-1"] },
    ])
  })

  it("resolves namespaces through ctx.get when the gateway has no direct property", async () => {
    const calls: Call[] = []
    const projects = fakeNamespace({ list: { ok: true, value: [{ id: "PRJ-1" }] } }, calls)
    const { client } = published({}, (name) => name === "remote.matterProjects" ? projects : undefined)

    expect(await client.read("matterProjects/list")).toEqual([{ id: "PRJ-1" }])
    expect(calls).toEqual([{ method: "list", args: [] }])
  })

  it("rejects with the generated Remote error envelope", async () => {
    const calls: Call[] = []
    const documents = fakeNamespace({
      tree: {
        ok: false,
        error: { code: "access/denied", message: "not allowed" },
      },
    }, calls)
    const { client } = published({ matterDocuments: documents })

    await expect(client.read("matterDocuments/tree")).rejects.toMatchObject({
      code: "access/denied",
      message: "not allowed",
    })
    expect(client.peek("matterDocuments/tree")).toEqual({
      status: "error",
      error: { code: "access/denied", message: "not allowed" },
    })
  })

  it("rejects when the namespace or method is not mounted", async () => {
    const { client } = published({})
    await expect(client.read("matterIssues/list")).rejects.toThrow("matterIssues Remote namespace is unavailable")

    const empty = fakeNamespace({}, [])
    const missing = published({ matterIssues: empty }).client
    await expect(missing.read("matterIssues/get", { issueId: "ISS-1" })).rejects.toThrow("matterIssues/get Remote method is unavailable")
    await expect(missing.read("invalid")).rejects.toThrow("invalid Remote method")
  })

  it("reuses one cached namespace read across callers", async () => {
    const calls: Call[] = []
    const documents = fakeNamespace({ tree: { ok: true, value: [] } }, calls)
    const { client } = published({ matterDocuments: documents })

    await client.read("matterDocuments/tree")
    await client.read("matterDocuments/tree")
    expect(calls).toHaveLength(1)
  })
})
