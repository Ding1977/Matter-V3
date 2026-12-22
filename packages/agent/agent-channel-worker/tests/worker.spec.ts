import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import type { MatterDb } from "@matter/storage"
import { createAgentChannelService, type AgentChannelService, type ChannelMember } from "@matter/agent-channel"
import { ChannelWorker, WorkerTaskError, type ChannelWorkerRuntime } from "../src/index.ts"

const dirs: string[] = []
const OWNER: ChannelMember = { memberId: "USR-A", role: "member" }
const WORKER: ChannelMember = { memberId: "USR-B", role: "member" }
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function setup(leaseMs = 50): { db: MatterDb; channel: AgentChannelService } {
  const dir = mkdtempSync(join(tmpdir(), "matter-channel-worker-"))
  dirs.push(dir)
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
  db.transaction((tx) => {
    for (const [id, email, name] of [["USR-A", "alice@example.com", "Alice"], ["USR-B", "bob@example.com", "Bob"]] as const) {
      tx.users.insert({ id, email, name, status: "active", kind: "agent", createdAt: 1 })
      tx.workspaces.upsertMember({ workspaceId: "WS-1", userId: id, role: "member", at: 1 })
    }
  })
  const channel = createAgentChannelService(db, { workspaceId: "WS-1" })
  const created = channel.createChannel(OWNER, { requestId: "ch", name: "pair", policy: { leaseMs, maxAttempts: 2, retryBaseMs: 10 } })
  channel.addParticipant(OWNER, created.id, WORKER.memberId, "worker")
  channel.requestHandoff(OWNER, { requestId: "req", channelId: created.id, assigneeId: WORKER.memberId, bodyMd: "run this" })
  return { db, channel }
}

const silent = { warn() {} }

describe("ChannelWorker", () => {
  it("accepts a ready request, heartbeats a long runtime, writes one result message and completes", async () => {
    const { db, channel } = setup()
    let heartbeatCalls = 0
    const runtime: ChannelWorkerRuntime = {
      async execute(task) {
        expect(task.requestMessage.bodyMd).toBe("run this")
        expect(task.leaseVersion).toBe(1)
        await new Promise(resolve => setTimeout(resolve, 75))
        heartbeatCalls += 1
        await task.heartbeat()
        return "runtime result"
      },
    }
    const worker = new ChannelWorker({ member: WORKER, client: channel, runtime, heartbeatMs: 15, pollMs: 5, onError: silent.warn })
    expect(await worker.runOnce(new AbortController().signal)).toBe(true)
    const handoff = channel.getHandoff(OWNER, "DSP-1")
    expect(handoff).toMatchObject({ status: "completed", attemptCount: 1, resultMessageId: "MSG-2" })
    expect(heartbeatCalls).toBe(1)
    const result = channel.readMessages(OWNER, "CHN-1").messages.find(m => m.id === "MSG-2")
    expect(result).toMatchObject({ kind: "result", bodyMd: "runtime result", requestMessageId: "MSG-1" })
    expect(db.read(tx => tx.channelMessages.maxSeq("CHN-1"))).toBe(2)
    expect(await worker.runOnce(new AbortController().signal)).toBe(false)
  })

  it("renews at least twice per accepted lease window even when configured cadence is longer", async () => {
    const { channel } = setup() // leaseMs=50, maxAttempts=2
    let heartbeatCalls = 0
    const runtime: ChannelWorkerRuntime = {
      async execute(task) {
        await new Promise(resolve => setTimeout(resolve, 130))
        heartbeatCalls += 1
        const renewed = await task.heartbeat()
        expect(renewed.leaseExpiresAt).toBeGreaterThan(task.handoff.leaseExpiresAt ?? 0)
        return "kept alive across lease windows"
      },
    }
    // Configured cadence is far longer than the 50ms channel lease. The worker
    // must derive its timer from the accepted lease expiry instead of expiring.
    const worker = new ChannelWorker({ member: WORKER, client: channel, runtime, heartbeatMs: 1_000, pollMs: 5, onError: silent.warn })
    expect(await worker.runOnce(new AbortController().signal)).toBe(true)
    expect(heartbeatCalls).toBe(1)
    expect(channel.getHandoff(OWNER, "DSP-1")).toMatchObject({ status: "completed", attemptCount: 1, leaseVersion: 1, resultMessageId: "MSG-2" })
    expect(channel.readMessages(OWNER, "CHN-1").messages.find(m => m.id === "MSG-2")).toMatchObject({ kind: "result", bodyMd: "kept alive across lease windows" })
  })

  it("settles classified retryable failures, then lets a later attempt succeed", async () => {
    const { channel } = setup()
    let calls = 0
    const runtime: ChannelWorkerRuntime = {
      async execute() {
        calls += 1
        if (calls === 1) throw new WorkerTaskError("TEMP_TOOL", "try later", true)
        return "second attempt ok"
      },
    }
    const worker = new ChannelWorker({ member: WORKER, client: channel, runtime, heartbeatMs: 1_000, pollMs: 5 })
    expect(await worker.runOnce(new AbortController().signal)).toBe(true)
    let handoff = channel.getHandoff(OWNER, "DSP-1")
    expect(handoff).toMatchObject({ status: "retry_wait", attemptCount: 1, errorCode: "TEMP_TOOL", errorMessage: "try later" })
    channel.releaseDue(Date.now() + 1_000)
    expect(await worker.runOnce(new AbortController().signal)).toBe(true)
    handoff = channel.getHandoff(OWNER, "DSP-1")
    expect(handoff).toMatchObject({ status: "completed", attemptCount: 2 })
  })

  it("treats unknown runtime failures as non-retryable by default and never executes them twice", async () => {
    const { channel } = setup()
    let calls = 0
    const runtime: ChannelWorkerRuntime = {
      async execute() { calls += 1; throw new Error("ambiguous side effect") },
    }
    const worker = new ChannelWorker({ member: WORKER, client: channel, runtime, heartbeatMs: 1_000, pollMs: 5, onError: silent.warn })
    expect(await worker.runOnce(new AbortController().signal)).toBe(true)
    expect(channel.getHandoff(OWNER, "DSP-1")).toMatchObject({ status: "failed", errorCode: "WORKER_RUNTIME_FAILED", errorMessage: "ambiguous side effect", attemptCount: 1 })
    expect(await worker.runOnce(new AbortController().signal)).toBe(false)
    expect(calls).toBe(1)
  })

  it("forwards usage carried by a classified runtime failure into the explicit ledger", async () => {
    const { channel } = setup()
    const runtime: ChannelWorkerRuntime = {
      async execute() { throw new WorkerTaskError("STOPPED_AFTER_USAGE", "failed after partial work", false, { tokenUnits: 42, toolCalls: 1, source: "worker-test" }) },
    }
    const worker = new ChannelWorker({ member: WORKER, client: channel, runtime, heartbeatMs: 1_000, pollMs: 5 })
    expect(await worker.runOnce(new AbortController().signal)).toBe(true)
    expect(channel.getHandoff(OWNER, "DSP-1")).toMatchObject({ status: "failed", errorCode: "STOPPED_AFTER_USAGE", attemptCount: 1 })
    expect(channel.listUsage(OWNER, "CHN-1")).toEqual([expect.objectContaining({ handoffId: "DSP-1", attemptCount: 1, tokenUnits: 42, toolCalls: 1, source: "worker-test" })])
  })

  it("lets only one concurrent worker claim the same queued handoff", async () => {
    const { channel } = setup(5_000)
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const runtime: ChannelWorkerRuntime = { async execute() { await gate; return "one winner" } }
    const first = new ChannelWorker({ member: WORKER, client: channel, runtime, heartbeatMs: 1_000, pollMs: 5, onError: silent.warn })
    const second = new ChannelWorker({ member: WORKER, client: channel, runtime, heartbeatMs: 1_000, pollMs: 5, onError: silent.warn })
    const one = first.runOnce(new AbortController().signal)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(await second.runOnce(new AbortController().signal)).toBe(false)
    release()
    expect(await one).toBe(true)
    expect(channel.getHandoff(OWNER, "DSP-1")).toMatchObject({ status: "completed", attemptCount: 1, leaseVersion: 1 })
  })

  it("registers worker presence on run start and sends heartbeat pings while polling", async () => {
    const { db, channel } = setup()
    const runtime: ChannelWorkerRuntime = { async execute() { return "never" } }
    const worker = new ChannelWorker({ member: WORKER, client: channel, runtime, runtimeName: "codex", presenceMs: 5, heartbeatMs: 1_000, pollMs: 5, onError: silent.warn })
    const controller = new AbortController()
    const running = worker.run(controller.signal)
    await new Promise(resolve => setTimeout(resolve, 25))
    controller.abort()
    await running
    const views = channel.listWorkers(OWNER, "CHN-1")
    expect(views).toEqual([expect.objectContaining({ memberId: WORKER.memberId, name: "Bob", kind: "agent", registered: true, online: true, runtime: "codex" })])
    const row = db.read(tx => tx.channelWorkers.get("WS-1", WORKER.memberId))
    expect(row).toMatchObject({ memberId: WORKER.memberId, workerId: WORKER.memberId, runtime: "codex" })
  })

  it("re-registers presence on a later heartbeat when the initial registration failed transiently", async () => {
    const { db, channel } = setup()
    let registerCalls = 0
    const client = {
      ...channel,
      registerWorker: (member: ChannelMember, input?: { readonly workerId?: string; readonly runtime?: string }) => {
        registerCalls += 1
        if (registerCalls === 1) throw new Error("temporary presence failure")
        return channel.registerWorker(member, input)
      },
    }
    const runtime: ChannelWorkerRuntime = { async execute() { return "done" } }
    const worker = new ChannelWorker({ member: WORKER, client, runtime, runtimeName: "codex", presenceMs: 5, heartbeatMs: 1_000, pollMs: 5, onError: silent.warn })
    const controller = new AbortController()
    const running = worker.run(controller.signal)
    await new Promise(resolve => setTimeout(resolve, 30))
    controller.abort()
    await running
    expect(registerCalls).toBe(2)
    expect(db.read(tx => tx.channelWorkers.get("WS-1", WORKER.memberId))).toMatchObject({ workerId: WORKER.memberId, runtime: "codex" })
  })
})
