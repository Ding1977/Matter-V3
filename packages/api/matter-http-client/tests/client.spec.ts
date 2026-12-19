import { createServer } from "node:http"
import { afterEach, describe, expect, it } from "vitest"
import { createMatterHttpClient, MatterRemoteError } from "../src/index.ts"

const servers: Array<ReturnType<typeof createServer>> = []

async function stub(status: number, body: unknown, capture?: (value: { url?: string; auth?: string; body?: string }) => void): Promise<string> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on("data", chunk => { chunks.push(chunk as Buffer) })
    req.on("end", () => {
      capture?.({ ...(req.url === undefined ? {} : { url: req.url }), ...(req.headers.authorization === undefined ? {} : { auth: req.headers.authorization }), body: Buffer.concat(chunks).toString("utf8") })
      res.writeHead(status, { "content-type": "application/json" })
      res.end(typeof body === "string" ? body : JSON.stringify(body))
    })
  })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  if (address === null || typeof address === "string") throw new Error("no port")
  return `http://127.0.0.1:${String(address.port)}`
}

afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise<void>(resolve => server.close(() => resolve()))
})

describe("MatterHttpClient", () => {
  it("posts named args with a bearer token and unwraps success", async () => {
    let seen: { url?: string; auth?: string; body?: string } = {}
    const baseUrl = await stub(200, { ok: true, value: [{ id: "ISS-1" }] }, value => { seen = value })
    const client = createMatterHttpClient({ baseUrl, token: "pat-1" })
    await expect(client.call("matterIssues/list", {})).resolves.toEqual([{ id: "ISS-1" }])
    expect(seen.url).toBe("/api/matterIssues/list")
    expect(seen.auth).toBe("Bearer pat-1")
    expect(JSON.parse(seen.body ?? "{}")).toEqual({ args: {} })
  })

  it("throws a domain failure with its code, message and details", async () => {
    const baseUrl = await stub(200, { ok: false, error: { code: "issue/conflict", message: "stale", details: { issueId: "ISS-1", rev: 2 } } })
    const client = createMatterHttpClient({ baseUrl, token: "pat-1" })
    const error = await client.call("matterIssues/update", { request: {} }).catch((value: unknown) => value)
    expect(error).toBeInstanceOf(MatterRemoteError)
    expect(error).toMatchObject({ code: "issue/conflict", message: "stale", details: { issueId: "ISS-1", rev: 2 } })
  })

  it("reads the token source on every request", async () => {
    const seen: string[] = []
    const baseUrl = await stub(200, { ok: true, value: [] }, value => { if (value.auth !== undefined) seen.push(value.auth) })
    let token = "first"
    const client = createMatterHttpClient({ baseUrl, token: () => token })
    await client.call("matterIssues/list", {})
    token = "second"
    await client.call("matterIssues/list", {})
    expect(seen).toEqual(["Bearer first", "Bearer second"])
  })

  it("rejects a missing token without sending a request", async () => {
    const client = createMatterHttpClient({ baseUrl: "http://127.0.0.1:1", token: () => undefined })
    await expect(client.call("matterIssues/list", {})).rejects.toMatchObject({ code: "identity/unauthorized" })
  })

  it("folds network failures and non-envelope answers into transport failures", async () => {
    const missing = createMatterHttpClient({ baseUrl: "http://127.0.0.1:1", token: "pat" })
    await expect(missing.call("matterIssues/list", {})).rejects.toMatchObject({ code: "http/transport-failed" })
    const baseUrl = await stub(500, "not-json")
    const malformed = createMatterHttpClient({ baseUrl, token: "pat" })
    await expect(malformed.call("matterIssues/list", {})).rejects.toMatchObject({ code: "http/invalid-response" })
  })
})
