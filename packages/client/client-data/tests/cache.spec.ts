import { describe, expect, it } from "vitest"
import { createMatterClient, keyOf } from "../src/client/domain/cache.ts"
import type { MatterEvent, MatterTransport } from "../src/client/contract/index.ts"

/** A transport that records calls and answers from a fixed table. */
function createTransport(answers: Readonly<Record<string, unknown>> = {}) {
  const calls: { method: string; args?: Readonly<Record<string, unknown>> }[] = []
  const transport: MatterTransport = {
    call: (method, args) => {
      calls.push(args === undefined ? { method } : { method, args })
      if (!(method in answers)) return Promise.reject({ code: "gateway/bad-request", message: method })
      return Promise.resolve(answers[method])
    },
  }
  return { transport, calls }
}

/** One promise whose settlement is controlled by the test. */
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe("query keys", () => {
  it("treats parameter order as irrelevant", () => {
    expect(keyOf("matterIssues/list", { a: 1, b: 2 })).toEqual(keyOf("matterIssues/list", { b: 2, a: 1 }))
  })

  it("separates different values and different methods", () => {
    expect(keyOf("m", { a: 1 })).not.toEqual(keyOf("m", { a: 2 }))
    expect(keyOf("a/x", {})).not.toEqual(keyOf("b/x", {}))
  })

  it("gives the no-argument read an empty parameter string", () => {
    expect(keyOf("matterIssues/list").params).toBe("")
  })
})

describe("reads", () => {
  it("serves a settled value from the cache without calling again", async () => {
    const { transport, calls } = createTransport({ "matterIssues/list": [{ id: "ISS-1" }] })
    const client = createMatterClient(transport)

    await client.read("matterIssues/list")
    await client.read("matterIssues/list")

    expect(calls).toHaveLength(1)
  })

  it("merges concurrent reads of one key into a single call", async () => {
    const { transport, calls } = createTransport({ "matterIssues/list": [] })
    const client = createMatterClient(transport)

    await Promise.all([client.read("matterIssues/list"), client.read("matterIssues/list")])

    expect(calls).toHaveLength(1)
  })

  it("re-reads when a refresh is asked for", async () => {
    const { transport, calls } = createTransport({ "matterIssues/list": [] })
    const client = createMatterClient(transport)

    await client.read("matterIssues/list")
    await client.read("matterIssues/list", undefined, { refresh: true })

    expect(calls).toHaveLength(2)
  })

  it("settles a failure as error rather than an empty result", async () => {
    const { transport } = createTransport({})
    const client = createMatterClient(transport)

    await expect(client.read("matterIssues/list")).rejects.toBeDefined()
    expect(client.peek("matterIssues/list")).toEqual({
      status: "error",
      error: { code: "gateway/bad-request", message: "matterIssues/list" },
    })
  })

  it("maps a non-coded rejection to a transport error", async () => {
    const client = createMatterClient({ call: () => Promise.reject(new Error("offline")) })

    await expect(client.read("x/y")).rejects.toBeDefined()
    expect(client.peek("x/y")).toEqual({
      status: "error",
      error: { code: "client/transport", message: "offline" },
    })
  })

  it("starts idle before the first read", () => {
    const client = createMatterClient({ call: () => Promise.resolve(undefined) })
    expect(client.peek("matterIssues/list")).toEqual({ status: "idle" })
  })
})

describe("invalidation", () => {
  it("invalidates a read when an event names the entity it displays", async () => {
    const { transport } = createTransport({ "matterIssues/get": { id: "ISS-1", title: "a" } })
    const client = createMatterClient(transport)
    await client.read("matterIssues/get", { id: "ISS-1" })
    client.depend("matterIssues/get", { id: "ISS-1" }, "issue:ISS-1")

    const event: MatterEvent = { seq: 4, type: "issue/changed", entity: { kind: "issue", id: "ISS-1" } }
    client.dispatch(event)

    expect(client.peek("matterIssues/get", { id: "ISS-1" })).toEqual({ status: "idle" })
    expect(client.cursor()).toBe(4)
  })

  it("leaves unrelated reads settled", async () => {
    const { transport } = createTransport({
      "matterIssues/get": { id: "ISS-1" },
      "matterProjects/list": [],
    })
    const client = createMatterClient(transport)
    await client.read("matterIssues/get", { id: "ISS-1" })
    await client.read("matterProjects/list")
    client.depend("matterIssues/get", { id: "ISS-1" }, "issue:ISS-1")

    client.dispatch({ seq: 1, type: "issue/changed", entity: { kind: "issue", id: "ISS-1" } })

    expect(client.peek("matterProjects/list").status).toBe("ready")
  })

  it("invalidates the keys an event names explicitly", async () => {
    const { transport } = createTransport({ "matterIssues/list": [] })
    const client = createMatterClient(transport)
    await client.read("matterIssues/list")

    client.dispatch({
      seq: 2,
      type: "unknown/future",
      entity: { kind: "project", id: "PRJ-1" },
      invalidate: ["matterIssues/list?"],
    })

    expect(client.peek("matterIssues/list").status).toBe("idle")
  })

  it("keeps the highest cursor across out-of-order events", async () => {
    const client = createMatterClient({ call: () => Promise.resolve(undefined) })
    client.dispatch({ seq: 9, type: "a", entity: { kind: "issue", id: "1" } })
    client.dispatch({ seq: 3, type: "a", entity: { kind: "issue", id: "2" } })
    expect(client.cursor()).toBe(9)
  })
})

describe("writes", () => {
  it("invalidates reads of the written namespace", async () => {
    const { transport } = createTransport({
      "matterIssues/list": [],
      "matterProjects/list": [],
      "matterIssues/create": { id: "ISS-1" },
    })
    const client = createMatterClient(transport)
    await client.read("matterIssues/list")
    await client.read("matterProjects/list")

    await client.write("matterIssues/create", { title: "a" })

    expect(client.peek("matterIssues/list").status).toBe("idle")
    expect(client.peek("matterProjects/list").status).toBe("ready")
  })
})

describe("optimistic updates", () => {
  it("restores the pre-patch value on rollback", async () => {
    const { transport } = createTransport({ "matterIssues/list": [{ id: "ISS-1", title: "before" }] })
    const client = createMatterClient(transport)
    await client.read("matterIssues/list")

    const rollback = client.optimistic<{ id: string; title: string }[]>("matterIssues/list", undefined, (rows) =>
      rows.map((row) => ({ ...row, title: "after" })))
    expect(client.peek<{ title: string }[]>("matterIssues/list")).toEqual({
      status: "ready",
      value: [{ id: "ISS-1", title: "after" }],
    })

    rollback()
    expect(client.peek<{ title: string }[]>("matterIssues/list")).toEqual({
      status: "ready",
      value: [{ id: "ISS-1", title: "before" }],
    })
  })

  it("is a no-op when the key has no settled value", () => {
    const client = createMatterClient({ call: () => Promise.resolve(undefined) })
    const rollback = client.optimistic("matterIssues/list", undefined, (rows: unknown[]) => rows)
    expect(() => { rollback() }).not.toThrow()
    expect(client.peek("matterIssues/list")).toEqual({ status: "idle" })
  })
})

describe("subscribers", () => {
  it("notifies on settle and unsubscribes cleanly", async () => {
    const { transport } = createTransport({ "matterIssues/list": [] })
    const client = createMatterClient(transport)
    let notifications = 0
    const off = client.subscribe("matterIssues/list", undefined, () => { notifications += 1 })

    await client.read("matterIssues/list")
    expect(notifications).toBeGreaterThan(0)

    const settled = notifications
    off()
    await client.read("matterIssues/list", undefined, { refresh: true })
    expect(notifications).toBe(settled)
  })
})

describe("superseded reads", () => {
  it("starts a new request when refresh is requested during an in-flight read", async () => {
    const before = deferred<string[]>()
    const after = deferred<string[]>()
    let calls = 0
    const client = createMatterClient({
      call: () => {
        calls += 1
        return calls === 1 ? before.promise : after.promise
      },
    })

    const stale = client.read<string[]>("matterIssues/list")
    const refreshing = client.read<string[]>("matterIssues/list", undefined, { refresh: true })
    expect(calls).toBe(2)
    after.resolve(["after"])
    await expect(refreshing).resolves.toEqual(["after"])
    before.resolve(["before"])
    await expect(stale).resolves.toEqual(["before"])

    expect(client.peek("matterIssues/list")).toEqual({ status: "ready", value: ["after"] })
  })

  it("ignores a pre-write read that settles after a fresh post-write read", async () => {
    const before = deferred<string[]>()
    const after = deferred<string[]>()
    let reads = 0
    const client = createMatterClient({
      call: async (method) => {
        if (method === "matterIssues/update") return { id: "ISS-1" }
        reads += 1
        return reads === 1 ? before.promise : after.promise
      },
    })

    const stale = client.read<string[]>("matterIssues/list")
    await client.write("matterIssues/update", { request: { issueId: "ISS-1" } })
    const fresh = client.read<string[]>("matterIssues/list")
    after.resolve(["ISS-1"])
    await expect(fresh).resolves.toEqual(["ISS-1"])
    before.resolve([])
    await expect(stale).resolves.toEqual([])

    expect(client.peek("matterIssues/list")).toEqual({ status: "ready", value: ["ISS-1"] })
  })
})
