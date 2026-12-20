import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AddressInfo } from "node:net"
import { afterEach, expect, it } from "vitest"
import { createAgentChannelService } from "@matter/agent-channel"
import { createIdentityService } from "@matter/identity"
import { createMatterHttpServer } from "@matter/mcp"
import { openMatterDb } from "@matter/storage-sqlite"
import { ChannelWorker, RemoteWorkerChannelClient, RemoteWorkerRpcError, type ChannelWorkerRuntime } from "../src/index.ts"

const dirs: string[] = []
const servers: ReturnType<typeof createMatterHttpServer>[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))))
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

it("runs a ChannelWorker over the real authenticated HTTP worker RPC round trip", async () => {
  const dir = mkdtempSync(join(tmpdir(), "matter-worker-remote-"))
  dirs.push(dir)
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
  const identity = createIdentityService(db)
  identity.createOwner({ requestId: "owner", email: "owner@example.com", name: "Owner", workspaceSlug: "w", workspaceName: "W", password: "secret" })
  const agent = identity.addMember({ requestId: "agent", workspaceId: "WS-1", email: "agent@example.com", name: "Agent", role: "member", kind: "agent" })
  const pat = identity.createPersonalToken({ requestId: "agent-pat", userId: agent.userId, name: "worker-host", scopes: ["channel.work"] })
  const channels = createAgentChannelService(db, { workspaceId: "WS-1" })
  const owner = { memberId: "USR-1", role: "owner" as const }
  const workerMember = { memberId: agent.userId, role: "member" as const }
  const channel = channels.createChannel(owner, { requestId: "ch", name: "cross-client" })
  channels.addParticipant(owner, channel.id, workerMember.memberId, "worker")
  channels.requestHandoff(owner, { requestId: "req", channelId: channel.id, assigneeId: workerMember.memberId, bodyMd: "execute through remote worker RPC" })

  const server = createMatterHttpServer({ db, workspaceId: "WS-1" })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
  const client = new RemoteWorkerChannelClient({ baseUrl, token: pat.token })
  const runtime: ChannelWorkerRuntime = {
    async execute(task) {
      expect(task.requestMessage.bodyMd).toBe("execute through remote worker RPC")
      expect((await task.heartbeat()).status).toBe("leased")
      return { output: "remote round trip result", usage: { tokenUnits: 123, toolCalls: 2, source: "remote-test" } }
    },
  }
  const worker = new ChannelWorker({ member: workerMember, client, runtime, heartbeatMs: 60_000, pollMs: 5 })
  expect(await worker.runOnce(new AbortController().signal)).toBe(true)
  expect(channels.getHandoff(owner, "DSP-1")).toMatchObject({ status: "completed", attemptCount: 1, resultMessageId: "MSG-2" })
  expect(channels.readMessages(owner, channel.id).messages.at(-1)).toMatchObject({ kind: "result", bodyMd: "remote round trip result" })
  expect(channels.listUsage(owner, channel.id)).toEqual([expect.objectContaining({ handoffId: "DSP-1", attemptCount: 1, tokenUnits: 123, toolCalls: 2, source: "remote-test" })])

  const invalid = new RemoteWorkerChannelClient({ baseUrl, token: "bad-token" })
  await expect(invalid.inbox(workerMember)).rejects.toMatchObject({ code: "unauthorized", status: 401 })
  await expect(invalid.inbox(workerMember)).rejects.toBeInstanceOf(RemoteWorkerRpcError)
  const missing = new RemoteWorkerChannelClient({ baseUrl: "http://127.0.0.1:1", token: pat.token, timeoutMs: 300 })
  await expect(missing.inbox(workerMember)).rejects.toMatchObject({ code: "WORKER_TRANSPORT_FAILED" })
})
