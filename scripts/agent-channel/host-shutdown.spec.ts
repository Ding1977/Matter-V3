import { createServer, get as httpGet, type IncomingMessage } from "node:http"
import type { AddressInfo } from "node:net"
import { describe, expect, it } from "vitest"
import { createHostShutdown } from "./host-shutdown.ts"

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("condition was not reached before timeout")
    await new Promise<void>(resolve => setTimeout(resolve, 5))
  }
}

async function listen(server: ReturnType<typeof createServer>): Promise<number> {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  return (server.address() as AddressInfo).port
}

function openSse(port: number): Promise<{ readonly response: IncomingMessage; readonly destroy: () => void }> {
  const client = httpGet({ host: "127.0.0.1", port, path: "/events" })
  return new Promise((resolve, reject) => {
    client.once("error", reject)
    client.once("response", response => {
      response.resume()
      resolve({ response, destroy: () => { client.destroy() } })
    })
  })
}

function sseServer(): ReturnType<typeof createServer> {
  return createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" })
    response.write("data: open\n\n")
  })
}

describe("Host graceful shutdown", () => {
  it("drops an active SSE connection after maintenance stops and closes the database once", async () => {
    const server = sseServer()
    const port = await listen(server)
    const sse = await openSse(port)
    let socketClosed = false
    sse.response.once("close", () => { socketClosed = true })
    let settleMaintenance!: () => void
    const maintenance = new Promise<void>(resolve => { settleMaintenance = resolve })
    let aborts = 0
    let databaseCloses = 0
    let exitCode: number | undefined
    const shutdown = createHostShutdown({
      server,
      abortMaintenance: () => { aborts += 1 },
      maintenanceRuns: [maintenance],
      closeDb: () => { databaseCloses += 1 },
      exit: code => { exitCode = code },
      forceTimeoutMs: 2_000,
    })
    shutdown()
    shutdown()
    expect(aborts).toBe(1)
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(exitCode).toBeUndefined()
    expect(databaseCloses).toBe(0)
    settleMaintenance()
    await waitFor(() => exitCode !== undefined)
    expect(exitCode).toBe(0)
    expect(databaseCloses).toBe(1)
    await waitFor(() => socketClosed)
    sse.destroy()
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
  })

  it("forces exit after the timeout when maintenance never settles", async () => {
    const server = sseServer()
    const port = await listen(server)
    const sse = await openSse(port)
    const neverSettles = new Promise<void>(() => {})
    let databaseCloses = 0
    let exits = 0
    let exitCode: number | undefined
    const shutdown = createHostShutdown({
      server,
      abortMaintenance: () => {},
      maintenanceRuns: [neverSettles],
      closeDb: () => { databaseCloses += 1 },
      exit: code => { exits += 1; exitCode = code },
      forceTimeoutMs: 50,
    })
    shutdown()
    await waitFor(() => exitCode !== undefined)
    expect(exitCode).toBe(0)
    expect(databaseCloses).toBe(1)
    expect(exits).toBe(1)
    shutdown()
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(exits).toBe(1)
    sse.destroy()
    server.closeAllConnections()
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
  })
})
