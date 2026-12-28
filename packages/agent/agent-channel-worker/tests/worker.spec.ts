import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import type { MatterDb } from "@matter/storage"
import { ChannelError, createAgentChannelService, type AgentChannelService, type ChannelMember } from "@matter/agent-channel"
import { ChannelWorker, RemoteWorkerRpcError, WorkerTaskError, type ChannelWorkerRuntime, type WorkerChannelClient } from "../src/index.ts"

const dirs: string[] = []
const OWNER: ChannelMember = { memberId: "USR-A", role: "member" }
const WORKER: ChannelMember = { memberId: "USR-B", role: "member" }
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

/**
 * Lease expiry is evaluated against the channel service clock (`now()`), while the worker
 * schedules heartbeats on real Node timers. With both on the real wall clock, these 50ms
 * test leases race CI scheduler stalls: a delayed timer can fire after `leaseExpiresAt`
 * and turn a healthy heartbeat into `channel/lease-invalid`. Inject one manual clock into
 * both the DB (idempotency expiry) and the channel service; virtual time advances only
 * when a test calls `advance(ms)` (or through the heartbeat wrapper below), so lease
 * expiry is deterministic and independent of host load. Do not revert to `Date.now`.
 */
function setup(leaseMs = 50): { db: MatterDb; channel: AgentChannelService; advance(ms: number): void } {
  const dir = mkdtempSync(join(tmpdir(), "matter-channel-worker-"))
  dirs.push(dir)
  let clock = 1_000
  const now = (): number => clock
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1", now })
  db.transaction((tx) => {
    for (const [id, email, name] of [["USR-A", "alice@example.com", "Alice"], ["USR-B", "bob@example.com", "Bob"]] as const) {
      tx.users.insert({ id, email, name, status: "active", kind: "agent", createdAt: 1 })
      tx.workspaces.upsertMember({ workspaceId: "WS-1", userId: id, role: "member", at: 1 })
    }
  })
  const channel = createAgentChannelService(db, { workspaceId: "WS-1", now })
  const created = channel.createChannel(OWNER, { requestId: "ch", name: "pair", policy: { leaseMs, maxAttempts: 2, retryBaseMs: 10 } })
  channel.addParticipant(OWNER, created.id, WORKER.memberId, "worker")
  channel.requestHandoff(OWNER, { requestId: "req", channelId: created.id, assigneeId: WORKER.memberId, bodyMd: "run this" })
  return { db, channel, advance(ms) { clock += ms } }
}

const silent = { warn() {} }

function wrapClient(channel: AgentChannelService, overrides: Partial<WorkerChannelClient> = {}): WorkerChannelClient {
  return {
    inbox: member => channel.inbox(member),
    accept: (member, input) => channel.accept(member, input),
    heartbeat: (member, handoffId, leaseVersion) => channel.heartbeat(member, handoffId, leaseVersion),
    complete: (member, input) => channel.complete(member, input),
    fail: (member, input) => channel.fail(member, input),
    release: (member, input) => channel.release(member, input),
    readMessages: (member, channelId, options) => channel.readMessages(member, channelId, options),
    ...overrides,
  }
}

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
    const { channel, advance } = setup() // leaseMs=50, maxAttempts=2
    let heartbeatCalls = 0
    let autoRenewals = 0
    // Configured cadence is far longer than the 50ms channel lease. The worker must derive
    // its timer from the accepted lease expiry (25ms = leaseMs/2) instead of using 1000ms.
    // Virtual time moves 25ms per successful heartbeat, so the 50ms lease stays live across
    // renewals; a worker on the configured 1000ms cadence produces no renewal during the
    // bounded real-time wait below, leaving the clock frozen at accept time. The manual
    // heartbeat then renews to the same leaseExpiresAt as the accepted lease and the strict
    // `>` assertion fails, preserving the "renew at least twice per window" regression.
    const client = wrapClient(channel, {
      heartbeat: async (member, handoffId, leaseVersion) => {
        const renewed = await channel.heartbeat(member, handoffId, leaseVersion)
        autoRenewals += 1
        advance(25)
        return renewed
      },
    })
    const runtime: ChannelWorkerRuntime = {
      async execute(task) {
        const started = Date.now()
        while (autoRenewals < 4 && Date.now() - started < 900) {
          await new Promise(resolve => setTimeout(resolve, 5))
        }
        heartbeatCalls += 1
        const renewed = await task.heartbeat()
        expect(renewed.leaseExpiresAt).toBeGreaterThan(task.handoff.leaseExpiresAt ?? 0)
        return "kept alive across lease windows"
      },
    }
    const worker = new ChannelWorker({ member: WORKER, client, runtime, heartbeatMs: 1_000, pollMs: 5, onError: silent.warn })
    expect(await worker.runOnce(new AbortController().signal)).toBe(true)
    expect(heartbeatCalls).toBe(1)
    expect(channel.getHandoff(OWNER, "DSP-1")).toMatchObject({ status: "completed", attemptCount: 1, leaseVersion: 1, resultMessageId: "MSG-2" })
    expect(channel.readMessages(OWNER, "CHN-1").messages.find(m => m.id === "MSG-2")).toMatchObject({ kind: "result", bodyMd: "kept alive across lease windows" })
  })

  it("settles classified retryable failures, then lets a later attempt succeed", async () => {
    const { channel, advance } = setup()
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
    advance(1_000)
    channel.releaseDue()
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

  it("gives independent worker instances distinct idempotency keys so a shared queued snapshot cannot double-execute", async () => {
    const { channel } = setup()
    const snapshot = await channel.inbox(WORKER)
    expect(snapshot).toHaveLength(1)
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const acceptRequestIds: string[] = []
    const client = wrapClient(channel, {
      inbox: async () => snapshot,
      accept: async (member, input) => {
        acceptRequestIds.push(input.requestId)
        return await channel.accept(member, input)
      },
    })
    let executeCalls = 0
    const runtime: ChannelWorkerRuntime = {
      async execute() { executeCalls += 1; await gate; return "one winner" },
    }
    const first = new ChannelWorker({ member: WORKER, client, runtime, heartbeatMs: 1_000, pollMs: 5, onError: silent.warn })
    const second = new ChannelWorker({ member: WORKER, client, runtime, heartbeatMs: 1_000, pollMs: 5, onError: silent.warn })
    const running = Promise.all([first.runOnce(new AbortController().signal), second.runOnce(new AbortController().signal)])
    setTimeout(release, 50)
    const results = await running
    expect(results.filter(Boolean)).toHaveLength(1)
    expect(executeCalls).toBe(1)
    expect(acceptRequestIds).toHaveLength(2)
    expect(new Set(acceptRequestIds).size).toBe(2)
    const handoff = channel.getHandoff(OWNER, "DSP-1")
    expect(handoff).toMatchObject({ status: "completed", attemptCount: 1, resultMessageId: "MSG-2" })
    expect(channel.readMessages(OWNER, "CHN-1").messages.filter(message => message.kind === "result")).toHaveLength(1)
  })

  it("keeps the same request id when one worker instance retries a failed accept", async () => {
    const { channel } = setup()
    const requestIds: string[] = []
    let failFirstAccept = true
    const client = wrapClient(channel, {
      accept: async (member, input) => {
        requestIds.push(input.requestId)
        if (failFirstAccept) { failFirstAccept = false; throw new Error("socket closed") }
        return await channel.accept(member, input)
      },
    })
    const runtime: ChannelWorkerRuntime = { async execute() { return "retried okay" } }
    const worker = new ChannelWorker({ member: WORKER, client, runtime, heartbeatMs: 1_000, pollMs: 5, onError: silent.warn })
    expect(await worker.runOnce(new AbortController().signal)).toBe(false)
    expect(await worker.runOnce(new AbortController().signal)).toBe(true)
    expect(requestIds).toHaveLength(2)
    expect(requestIds[0]).toBe(requestIds[1])
    expect(channel.getHandoff(OWNER, "DSP-1")).toMatchObject({ status: "completed", attemptCount: 1 })
  })

  it("retries a transient complete failure with the same request id without rewriting success as failure", async () => {
    const { channel } = setup()
    let completeCalls = 0
    let failCalls = 0
    const client = wrapClient(channel, {
      complete: async (member, input) => {
        completeCalls += 1
        if (completeCalls <= 2) throw new Error("connection reset while sending result")
        return await channel.complete(member, input)
      },
      fail: async (member, input) => { failCalls += 1; return await channel.fail(member, input) },
    })
    const runtime: ChannelWorkerRuntime = {
      async execute() { return { output: "precious result", usage: { tokenUnits: 77, toolCalls: 2, source: "complete-retry-test" } } },
    }
    const worker = new ChannelWorker({ member: WORKER, client, runtime, heartbeatMs: 1_000, pollMs: 5, onError: silent.warn })
    expect(await worker.runOnce(new AbortController().signal)).toBe(true)
    expect(completeCalls).toBe(3)
    expect(failCalls).toBe(0)
    expect(channel.getHandoff(OWNER, "DSP-1")).toMatchObject({ status: "completed", attemptCount: 1, resultMessageId: "MSG-2" })
    expect(channel.readMessages(OWNER, "CHN-1").messages.at(-1)).toMatchObject({ kind: "result", bodyMd: "precious result" })
    expect(channel.listUsage(OWNER, "CHN-1")).toEqual([expect.objectContaining({ handoffId: "DSP-1", tokenUnits: 77, toolCalls: 2, source: "complete-retry-test" })])
  })

  it("reports an exhausted complete failure through onError without calling fail or corrupting the leased handoff", async () => {
    const { channel } = setup()
    let completeCalls = 0
    let failCalls = 0
    let heartbeatCalls = 0
    const errors: unknown[] = []
    const client = wrapClient(channel, {
      heartbeat: async (...args) => { heartbeatCalls += 1; return await channel.heartbeat(...args) },
      complete: async () => { completeCalls += 1; throw new Error("connection reset while sending result") },
      fail: async (member, input) => { failCalls += 1; return await channel.fail(member, input) },
    })
    const runtime: ChannelWorkerRuntime = {
      async execute() { return { output: "precious result", usage: { tokenUnits: 77, toolCalls: 2, source: "complete-exhausted-test" } } },
    }
    const worker = new ChannelWorker({ member: WORKER, client, runtime, heartbeatMs: 10, pollMs: 5, onError: error => { errors.push(error) } })
    expect(await worker.runOnce(new AbortController().signal)).toBe(true)
    expect(completeCalls).toBe(3)
    expect(failCalls).toBe(0)
    expect(errors).toEqual([expect.objectContaining({ message: "connection reset while sending result" })])
    const handoff = channel.getHandoff(OWNER, "DSP-1")
    expect(handoff).toMatchObject({ status: "leased", attemptCount: 1, leaseVersion: 1 })
    expect(handoff.errorCode).toBeUndefined()
    expect(handoff.resultMessageId).toBeUndefined()
    expect(channel.readMessages(OWNER, "CHN-1").messages.map(message => message.kind)).toEqual(["request"])
    expect(channel.listUsage(OWNER, "CHN-1")).toEqual([])
    const heartbeatsAtReturn = heartbeatCalls
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(heartbeatCalls).toBe(heartbeatsAtReturn)
  })

  it("settles deterministic result rejections as RESULT_REJECTED without retrying complete", async () => {
    const deterministicErrors: { readonly code: string; readonly make: () => Error }[] = [
      { code: "channel/invalid-request", make: () => new RemoteWorkerRpcError("channel/invalid-request", "bodyMd exceeds 65536 bytes", 400) },
      { code: "WORKER_BAD_REQUEST", make: () => new RemoteWorkerRpcError("WORKER_BAD_REQUEST", "worker RPC needs string bodyMd", 400) },
      { code: "channel/invalid-request", make: () => new ChannelError("channel/invalid-request", "usage.tokenUnits must be a non-negative safe integer") },
    ]
    for (const entry of deterministicErrors) {
      const { channel } = setup()
      let completeCalls = 0
      const failInputs: { readonly errorCode?: string; readonly retryable?: boolean; readonly usage?: unknown }[] = []
      const errors: unknown[] = []
      const client = wrapClient(channel, {
        complete: async () => { completeCalls += 1; throw entry.make() },
        fail: async (member, input) => { failInputs.push(input); return await channel.fail(member, input) },
      })
      const runtime: ChannelWorkerRuntime = {
        async execute() { return { output: "result rejected by validation", usage: { tokenUnits: 88, toolCalls: 3, source: "result-rejected-test" } } },
      }
      const worker = new ChannelWorker({ member: WORKER, client, runtime, heartbeatMs: 1_000, pollMs: 5, onError: error => { errors.push(error) } })
      expect(await worker.runOnce(new AbortController().signal)).toBe(true)
      expect(completeCalls).toBe(1)
      expect(failInputs).toHaveLength(1)
      expect(failInputs[0]).toMatchObject({ errorCode: "RESULT_REJECTED", retryable: false, usage: { tokenUnits: 88, toolCalls: 3, source: "result-rejected-test" } })
      const handoff = channel.getHandoff(OWNER, "DSP-1")
      expect(handoff).toMatchObject({ status: "failed", attemptCount: 1, errorCode: "RESULT_REJECTED" })
      expect(handoff.errorMessage).toContain(entry.code)
      expect(handoff.errorMessage).toContain(entry.make().message)
      expect(handoff.resultMessageId).toBeUndefined()
      expect(channel.readMessages(OWNER, "CHN-1").messages.map(message => message.kind)).toEqual(["request"])
      expect(channel.listUsage(OWNER, "CHN-1")).toEqual([expect.objectContaining({ handoffId: "DSP-1", tokenUnits: 88, toolCalls: 3, source: "result-rejected-test" })])
      expect(errors).toHaveLength(1)
      expect(errors[0]).toMatchObject({ name: entry.make().name, message: entry.make().message })
    }
  })

  it("does not fail or complete a handoff when complete loses its lease or credentials", async () => {
    const lostErrors: { readonly code: string; readonly make: () => Error }[] = [
      { code: "unauthorized", make: () => new RemoteWorkerRpcError("unauthorized", "worker PAT was revoked", 401) },
      { code: "forbidden", make: () => new RemoteWorkerRpcError("forbidden", "worker PAT lost channel.work", 403) },
      { code: "channel/lease-invalid", make: () => new RemoteWorkerRpcError("channel/lease-invalid", "lease expired", 409) },
    ]
    for (const entry of lostErrors) {
      const { channel } = setup()
      let completeCalls = 0
      let failCalls = 0
      const errors: unknown[] = []
      const client = wrapClient(channel, {
        complete: async () => { completeCalls += 1; throw entry.make() },
        fail: async (...args) => { failCalls += 1; return await channel.fail(...args) },
      })
      const runtime: ChannelWorkerRuntime = {
        async execute() { return { output: "result after credential loss", usage: { tokenUnits: 12, toolCalls: 1, source: "lost-complete-test" } } },
      }
      const worker = new ChannelWorker({ member: WORKER, client, runtime, heartbeatMs: 1_000, pollMs: 5, onError: error => { errors.push(error) } })
      expect(await worker.runOnce(new AbortController().signal)).toBe(true)
      expect(completeCalls).toBe(1)
      expect(failCalls).toBe(0)
      expect(errors).toHaveLength(1)
      expect(errors[0]).toMatchObject({ code: entry.code })
      const handoff = channel.getHandoff(OWNER, "DSP-1")
      expect(handoff).toMatchObject({ status: "leased", attemptCount: 1, leaseVersion: 1 })
      expect(handoff.errorCode).toBeUndefined()
      expect(handoff.resultMessageId).toBeUndefined()
      expect(channel.readMessages(OWNER, "CHN-1").messages.map(message => message.kind)).toEqual(["request"])
      expect(channel.listUsage(OWNER, "CHN-1")).toEqual([])
    }
  })

  it("aborts the runtime signal on a lease-loss or credential-loss heartbeat error and never settles the late result as success", async () => {
    const errorsToTry: (() => Error)[] = [
      () => new RemoteWorkerRpcError("channel/lease-invalid", "lease expired"),
      () => new ChannelError("channel/lease-invalid", "lease expired"),
      () => new RemoteWorkerRpcError("unauthorized", "worker PAT was revoked"),
      () => new RemoteWorkerRpcError("forbidden", "worker PAT no longer has channel.work"),
    ]
    for (const makeError of errorsToTry) {
      const { channel } = setup()
      let aborted = false
      let completeCalls = 0
      let failCalls = 0
      let releaseCalls = 0
      const errors: unknown[] = []
      const client = wrapClient(channel, {
        heartbeat: async () => { throw makeError() },
        complete: async (...args) => { completeCalls += 1; return await channel.complete(...args) },
        fail: async (...args) => { failCalls += 1; return await channel.fail(...args) },
        release: async (member, input) => { releaseCalls += 1; return await channel.release(member, input) },
      })
      const runtime: ChannelWorkerRuntime = {
        async execute(task) {
          return await new Promise<string>((resolve) => {
            const finish = (): void => { aborted = true; resolve("late result after lease loss") }
            if (task.signal.aborted) finish()
            else task.signal.addEventListener("abort", finish, { once: true })
          })
        },
      }
      const worker = new ChannelWorker({ member: WORKER, client, runtime, heartbeatMs: 5, pollMs: 5, onError: error => { errors.push(error) } })
      expect(await worker.runOnce(new AbortController().signal)).toBe(true)
      expect(aborted).toBe(true)
      expect(completeCalls).toBe(0)
      expect(failCalls).toBe(0)
      expect(releaseCalls).toBe(0)
      expect(errors.length).toBeGreaterThan(0)
      const handoff = channel.getHandoff(OWNER, "DSP-1")
      expect(handoff).toMatchObject({ status: "leased", attemptCount: 1, leaseVersion: 1 })
      expect(handoff.errorCode).toBeUndefined()
      expect(handoff.resultMessageId).toBeUndefined()
      expect(channel.readMessages(OWNER, "CHN-1").messages.map(message => message.kind)).toEqual(["request"])
    }
  })

  it("reports transient heartbeat errors through onError and lets the next heartbeat retry", async () => {
    const { channel } = setup()
    let heartbeatAttempts = 0
    let signalAborted = false
    const errors: unknown[] = []
    const client = wrapClient(channel, {
      heartbeat: async (...args) => {
        heartbeatAttempts += 1
        if (heartbeatAttempts === 1) throw new Error("temporary network glitch")
        return await channel.heartbeat(...args)
      },
    })
    const runtime: ChannelWorkerRuntime = {
      async execute(task) {
        task.signal.addEventListener("abort", () => { signalAborted = true })
        const started = Date.now()
        while (heartbeatAttempts < 2 && Date.now() - started < 1_000) await new Promise(resolve => setTimeout(resolve, 5))
        return "still healthy"
      },
    }
    const worker = new ChannelWorker({ member: WORKER, client, runtime, heartbeatMs: 5, pollMs: 5, onError: error => { errors.push(error) } })
    expect(await worker.runOnce(new AbortController().signal)).toBe(true)
    expect(heartbeatAttempts).toBeGreaterThanOrEqual(2)
    expect(errors).toEqual([expect.objectContaining({ message: "temporary network glitch" })])
    expect(signalAborted).toBe(false)
    expect(channel.getHandoff(OWNER, "DSP-1")).toMatchObject({ status: "completed", attemptCount: 1, resultMessageId: "MSG-2" })
    expect(channel.readMessages(OWNER, "CHN-1").messages.at(-1)).toMatchObject({ bodyMd: "still healthy" })
  })

  it("does not claim or mutate a handoff when the signal is already aborted", async () => {
    const { channel } = setup()
    let inboxCalls = 0
    let acceptCalls = 0
    const client = wrapClient(channel, {
      inbox: (member) => { inboxCalls += 1; return channel.inbox(member) },
      accept: async (member, input) => { acceptCalls += 1; return await channel.accept(member, input) },
    })
    const runtime: ChannelWorkerRuntime = { async execute() { throw new Error("must not run") } }
    const worker = new ChannelWorker({ member: WORKER, client, runtime, heartbeatMs: 1_000, pollMs: 5, onError: silent.warn })
    expect(await worker.runOnce(AbortSignal.abort())).toBe(false)
    expect(inboxCalls).toBe(0)
    expect(acceptCalls).toBe(0)
    expect(channel.getHandoff(OWNER, "DSP-1")).toMatchObject({ status: "queued", attemptCount: 0 })
    expect(channel.readMessages(OWNER, "CHN-1").messages.map(message => message.kind)).toEqual(["request"])
  })

  it("exits run immediately without presence or polling when the signal is already aborted", async () => {
    const { channel } = setup()
    let registerCalls = 0
    let heartbeatPresenceCalls = 0
    let inboxCalls = 0
    const client = wrapClient(channel, {
      registerWorker: (member, input) => { registerCalls += 1; return channel.registerWorker(member, input) },
      heartbeatWorker: (member, input) => { heartbeatPresenceCalls += 1; return channel.heartbeatWorker(member, input) },
      inbox: (member) => { inboxCalls += 1; return channel.inbox(member) },
    })
    const runtime: ChannelWorkerRuntime = { async execute() { throw new Error("must not run") } }
    const worker = new ChannelWorker({ member: WORKER, client, runtime, runtimeName: "codex", presenceMs: 5, heartbeatMs: 1_000, pollMs: 5, onError: silent.warn })
    await worker.run(AbortSignal.abort())
    expect(registerCalls).toBe(0)
    expect(heartbeatPresenceCalls).toBe(0)
    expect(inboxCalls).toBe(0)
  })

  it("stops before accept when the signal aborts while receiving the inbox snapshot", async () => {
    const { channel } = setup()
    const controller = new AbortController()
    let acceptCalls = 0
    const client = wrapClient(channel, {
      inbox: (member) => {
        const snapshot = channel.inbox(member)
        controller.abort()
        return snapshot
      },
      accept: async (member, input) => { acceptCalls += 1; return await channel.accept(member, input) },
    })
    const runtime: ChannelWorkerRuntime = { async execute() { throw new Error("must not run") } }
    const worker = new ChannelWorker({ member: WORKER, client, runtime, heartbeatMs: 1_000, pollMs: 5, onError: silent.warn })
    expect(await worker.runOnce(controller.signal)).toBe(false)
    expect(acceptCalls).toBe(0)
    expect(channel.getHandoff(OWNER, "DSP-1")).toMatchObject({ status: "queued", attemptCount: 0 })
  })

  it("releases an accepted handoff back to queued without a false failure when aborted while reading the request message", async () => {
    const { channel } = setup()
    const controller = new AbortController()
    let failCalls = 0
    let completeCalls = 0
    let releaseCalls = 0
    let executeCalls = 0
    const client = wrapClient(channel, {
      readMessages: async (member, channelId, options) => {
        controller.abort()
        return await channel.readMessages(member, channelId, options)
      },
      fail: async (member, input) => { failCalls += 1; return await channel.fail(member, input) },
      complete: async (...args) => { completeCalls += 1; return await channel.complete(...args) },
      release: async (member, input) => { releaseCalls += 1; return await channel.release(member, input) },
    })
    const runtime: ChannelWorkerRuntime = { async execute() { executeCalls += 1; return "must not run" } }
    const worker = new ChannelWorker({ member: WORKER, client, runtime, heartbeatMs: 1_000, pollMs: 5, onError: silent.warn })
    expect(await worker.runOnce(controller.signal)).toBe(true)
    expect(executeCalls).toBe(0)
    expect(failCalls).toBe(0)
    expect(completeCalls).toBe(0)
    expect(releaseCalls).toBe(1)
    const handoff = channel.getHandoff(OWNER, "DSP-1")
    expect(handoff).toMatchObject({ status: "queued", attemptCount: 0, leaseVersion: 1 })
    expect(handoff.leaseExpiresAt).toBeUndefined()
    expect(handoff.errorCode).toBeUndefined()
    expect(handoff.resultMessageId).toBeUndefined()
    expect(channel.readMessages(OWNER, "CHN-1").messages.map(message => message.kind)).toEqual(["request"])
    expect(channel.inbox(WORKER).map(item => item.id)).toEqual(["DSP-1"])
  })

  it("releases an abort right after accept and lets the next accept reuse the handoff with a fresh lease version", async () => {
    const { channel } = setup()
    const controller = new AbortController()
    let releaseCalls = 0
    let executeCalls = 0
    const seenLeaseVersions: number[] = []
    const client = wrapClient(channel, {
      accept: async (member, input) => {
        const accepted = await channel.accept(member, input)
        controller.abort()
        return accepted
      },
      release: async (member, input) => { releaseCalls += 1; return await channel.release(member, input) },
    })
    const runtime: ChannelWorkerRuntime = {
      async execute(task) { executeCalls += 1; seenLeaseVersions.push(task.leaseVersion); return "second accept result" },
    }
    const worker = new ChannelWorker({ member: WORKER, client, runtime, heartbeatMs: 1_000, pollMs: 5, onError: silent.warn })
    expect(await worker.runOnce(controller.signal)).toBe(true)
    expect(executeCalls).toBe(0)
    expect(releaseCalls).toBe(1)
    let handoff = channel.getHandoff(OWNER, "DSP-1")
    expect(handoff).toMatchObject({ status: "queued", attemptCount: 0, leaseVersion: 1 })
    expect(handoff.leaseExpiresAt).toBeUndefined()
    expect(channel.inbox(WORKER).map(item => item.id)).toEqual(["DSP-1"])

    expect(await worker.runOnce(new AbortController().signal)).toBe(true)
    expect(executeCalls).toBe(1)
    expect(seenLeaseVersions).toEqual([2])
    handoff = channel.getHandoff(OWNER, "DSP-1")
    expect(handoff).toMatchObject({ status: "completed", attemptCount: 1, leaseVersion: 2, resultMessageId: "MSG-2" })
  })

  it("releases the accepted lease when reading the request message rejects after an abort", async () => {
    const { channel } = setup()
    const controller = new AbortController()
    let releaseCalls = 0
    let executeCalls = 0
    const client = wrapClient(channel, {
      readMessages: async () => {
        controller.abort()
        throw new Error("read aborted")
      },
      release: async (member, input) => { releaseCalls += 1; return await channel.release(member, input) },
    })
    const runtime: ChannelWorkerRuntime = { async execute() { executeCalls += 1; return "must not run" } }
    const worker = new ChannelWorker({ member: WORKER, client, runtime, heartbeatMs: 1_000, pollMs: 5, onError: silent.warn })
    expect(await worker.runOnce(controller.signal)).toBe(true)
    expect(executeCalls).toBe(0)
    expect(releaseCalls).toBe(1)
    const handoff = channel.getHandoff(OWNER, "DSP-1")
    expect(handoff).toMatchObject({ status: "queued", attemptCount: 0, leaseVersion: 1 })
    expect(handoff.leaseExpiresAt).toBeUndefined()
  })

  it("reports a failed release and leaves the accepted handoff leased for expiry recovery", async () => {
    const { channel } = setup()
    const controller = new AbortController()
    const errors: unknown[] = []
    const releaseError = new RemoteWorkerRpcError("WORKER_RPC_FAILED", "release unavailable", 503)
    let executeCalls = 0
    const client = wrapClient(channel, {
      accept: async (member, input) => {
        const accepted = await channel.accept(member, input)
        controller.abort()
        return accepted
      },
      release: async () => { throw releaseError },
    })
    const runtime: ChannelWorkerRuntime = { async execute() { executeCalls += 1; return "must not run" } }
    const worker = new ChannelWorker({ member: WORKER, client, runtime, heartbeatMs: 1_000, pollMs: 5, onError: error => { errors.push(error) } })
    expect(await worker.runOnce(controller.signal)).toBe(true)
    expect(executeCalls).toBe(0)
    expect(errors).toEqual([releaseError])
    expect(channel.getHandoff(OWNER, "DSP-1")).toMatchObject({ status: "leased", attemptCount: 1, leaseVersion: 1 })
  })

  it("does not write a non-retryable runtime failure when the caller aborts a running task", async () => {
    const { channel } = setup()
    const controller = new AbortController()
    let failCalls = 0
    let releaseCalls = 0
    const client = wrapClient(channel, {
      fail: async (member, input) => { failCalls += 1; return await channel.fail(member, input) },
      release: async (member, input) => { releaseCalls += 1; return await channel.release(member, input) },
    })
    const runtime: ChannelWorkerRuntime = {
      async execute(task) {
        return await new Promise<string>((_resolve, reject) => {
          task.signal.addEventListener("abort", () => {
            reject(new WorkerTaskError("ABORTED", "runtime cancelled", false))
          }, { once: true })
        })
      },
    }
    const worker = new ChannelWorker({ member: WORKER, client, runtime, heartbeatMs: 1_000, pollMs: 5, onError: silent.warn })
    const running = worker.runOnce(controller.signal)
    await new Promise(resolve => setTimeout(resolve, 20))
    controller.abort()
    expect(await running).toBe(true)
    expect(failCalls).toBe(0)
    expect(releaseCalls).toBe(0)
    const handoff = channel.getHandoff(OWNER, "DSP-1")
    expect(handoff).toMatchObject({ status: "leased", attemptCount: 1, leaseVersion: 1 })
    expect(handoff.errorCode).toBeUndefined()
    expect(channel.readMessages(OWNER, "CHN-1").messages.map(message => message.kind)).toEqual(["request"])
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
