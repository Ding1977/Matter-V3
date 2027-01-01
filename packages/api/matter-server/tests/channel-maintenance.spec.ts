import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { createAgentChannelService, type ChannelMember } from "@matter/agent-channel"
import { openMatterDb } from "@matter/storage-sqlite"
import { addMember, bootstrap } from "../src/admin.ts"
import { startMatterServer, type RunningMatterServer } from "../src/server.ts"

const dirs: string[] = []
const servers: RunningMatterServer[] = []

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const OWNER: ChannelMember = { memberId: "owner", role: "owner" }

interface Leased {
  readonly dbFile: string
  readonly handoffId: string
  readonly owner: ChannelMember
}

/** Seed one channel whose only handoff is leased until `1_000 + policy.leaseMs`. */
function seedLeasedHandoff(): Leased {
  const dir = mkdtempSync(join(tmpdir(), "matter-channel-maintenance-"))
  dirs.push(dir)
  const dbFile = join(dir, "matter.sqlite")
  const now = (): number => 1_000
  const owner = bootstrap({ dbFile, workspaceId: "WS-1", email: "owner@example.com", name: "Owner", now })
  const worker = addMember({ dbFile, workspaceId: "WS-1", email: "worker@example.com", name: "Worker", role: "member", now })
  const db = openMatterDb({ file: dbFile, workspaceId: "WS-1", now })
  try {
    const channels = createAgentChannelService(db, { workspaceId: "WS-1", now })
    const ownerActor: ChannelMember = { memberId: owner.userId, role: OWNER.role }
    const workerActor: ChannelMember = { memberId: worker.userId, role: "member" }
    const channel = channels.createChannel(ownerActor, { requestId: "channel-1", name: "maintenance" })
    channels.addParticipant(ownerActor, channel.id, worker.userId, "worker")
    const { handoff } = channels.requestHandoff(ownerActor, {
      requestId: "request-1",
      channelId: channel.id,
      assigneeId: worker.userId,
      bodyMd: "work",
    })
    channels.accept(workerActor, { requestId: "accept-1", handoffId: handoff.id })
    return { dbFile, handoffId: handoff.id, owner: ownerActor }
  } finally {
    db.close()
  }
}

/** Read the seeded handoff through a domain service over the running server's database. */
function handoffStatus(server: RunningMatterServer, seeded: Leased): string {
  const channels = createAgentChannelService(server.db, { workspaceId: "WS-1", now: () => 1_000_000 })
  return channels.getHandoff(seeded.owner, seeded.handoffId).status
}

async function waitForStatus(server: RunningMatterServer, seeded: Leased, expected: readonly string[]): Promise<string> {
  const deadline = Date.now() + 5_000
  for (;;) {
    const status = handoffStatus(server, seeded)
    if (expected.includes(status)) return status
    if (Date.now() > deadline) throw new Error(`handoff stayed ${status}`)
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

describe("matter-server channel maintenance", () => {
  it("recovers an expired handoff lease while the server runs", async () => {
    const seeded = seedLeasedHandoff()
    const server = await startMatterServer({
      host: "127.0.0.1",
      port: 0,
      dbFile: seeded.dbFile,
      workspaceId: "WS-1",
      now: () => 1_000_000,
      channelMaintenance: { intervalMs: 5 },
    })
    servers.push(server)

    await expect(waitForStatus(server, seeded, ["retry_wait", "dead"])).resolves.toBe("retry_wait")
  })

  it("leaves an expired lease untouched when maintenance is disabled", async () => {
    const seeded = seedLeasedHandoff()
    const server = await startMatterServer({
      host: "127.0.0.1",
      port: 0,
      dbFile: seeded.dbFile,
      workspaceId: "WS-1",
      now: () => 1_000_000,
      channelMaintenance: { enabled: false },
    })
    servers.push(server)

    await new Promise(resolve => setTimeout(resolve, 50))
    expect(handoffStatus(server, seeded)).toBe("leased")
  })
})
