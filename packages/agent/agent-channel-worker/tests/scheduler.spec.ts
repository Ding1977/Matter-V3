import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import { createAgentChannelService, type ChannelMember } from "@matter/agent-channel"
import { ChannelScheduler } from "../src/index.ts"

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
const OWNER: ChannelMember = { memberId: "USR-A", role: "member" }
const WORKER: ChannelMember = { memberId: "USR-B", role: "member" }

it("recovers an expired lease into retry_wait and later releases due work for a new claim", async () => {
  const dir = mkdtempSync(join(tmpdir(), "matter-channel-scheduler-"))
  dirs.push(dir)
  let clock = 1_000
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
  const channel = createAgentChannelService(db, { workspaceId: "WS-1", now: () => clock })
  const created = channel.createChannel(OWNER, { requestId: "ch", name: "schedule", policy: { leaseMs: 50, maxAttempts: 2, retryBaseMs: 20 } })
  channel.addParticipant(OWNER, created.id, WORKER.memberId, "worker")
  channel.requestHandoff(OWNER, { requestId: "req", channelId: created.id, assigneeId: WORKER.memberId, bodyMd: "work" })
  channel.accept(WORKER, { requestId: "a1", handoffId: "DSP-1" })
  const scheduler = new ChannelScheduler({ client: channel, intervalMs: 5 })
  clock = 1_050
  const recovered = await scheduler.tick(clock)
  expect(recovered.recovered.map(h => [h.status, h.attemptCount, h.availableAt])).toEqual([["retry_wait", 1, 1_070]])
  expect(recovered.released).toEqual([])
  clock = 1_070
  const released = await scheduler.tick(clock)
  expect(released.released.map(h => [h.status, h.attemptCount])).toEqual([["queued", 1]])
  expect(channel.inbox(WORKER).map(h => h.id)).toEqual(["DSP-1"])
  const again = channel.accept(WORKER, { requestId: "a2", handoffId: "DSP-1" })
  expect(again).toMatchObject({ attemptCount: 2, leaseVersion: 2, status: "leased" })
  db.close()
})
