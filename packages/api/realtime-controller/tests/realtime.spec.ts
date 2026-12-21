import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Context } from "@deepseek-ai/cordis"
import type { RemoteInvocation } from "@deepseek-ai/dsh-typert-protocol"
import { afterEach, describe, expect, it } from "vitest"
import { MatterHttpClient } from "@matter/matter-http-client"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, MatterDb } from "@matter/storage"
import { RealtimeRemoteService, RealtimeService, type EventFrameDto } from "../src/index.ts"
import { RealtimeRemoteBackend } from "../src/remote-backend.ts"

const dirs: string[] = []
const OWNER: ActorContext = { kind: "owner", actorId: "owner", workspaceId: "WS-1" }

/**
 * Open a fresh database.
 * @returns the handle.
 */
function host(): MatterDb {
  const dir = mkdtempSync(join(tmpdir(), "matter-realtime-"))
  dirs.push(dir)
  return openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
}

/**
 * Append one outbox event.
 * @param db - database.
 * @param index - event index for id/at.
 * @param payload - event detail.
 */
function emit(db: MatterDb, index: number, payload?: unknown): void {
  db.transaction((tx) => {
    tx.outbox.append({
      type: "issue/changed",
      entityKind: "issue",
      entityId: `ISS-${String(index)}`,
      actorId: "USR-1",
      at: index,
      ...(payload === undefined ? {} : { payload }),
    })
  })
}

/**
 * Collect frames until the stream ends.
 * @param stream - async iterable.
 * @returns frames.
 */
async function collect(stream: AsyncIterable<EventFrameDto>): Promise<EventFrameDto[]> {
  const frames: EventFrameDto[] = []
  for await (const frame of stream) frames.push(frame)
  return frames
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("RealtimeService.follow", () => {
  it("yields existing events from the cursor and stops when aborted", async () => {
    const db = host()
    emit(db, 1)
    emit(db, 2)
    const service = new RealtimeService(db)
    const controller = new AbortController()
    const frames: EventFrameDto[] = []
    for await (const frame of service.follow({ since: 0, signal: controller.signal, pollMs: 5 })) {
      frames.push(frame)
      if (frames.length === 2) controller.abort()
    }
    expect(frames.map((frame) => frame.seq)).toEqual([1, 2])
    expect(frames[0]).toMatchObject({ type: "issue/changed", entityKind: "issue", entityId: "ISS-1" })
    db.close()
  })

  it("resumes after the last seen sequence", async () => {
    const db = host()
    emit(db, 1)
    emit(db, 2)
    const service = new RealtimeService(db)
    const controller = new AbortController()
    const frames: EventFrameDto[] = []
    for await (const frame of service.follow({ since: 1, signal: controller.signal, pollMs: 5 })) {
      frames.push(frame)
      controller.abort()
    }
    expect(frames.map((frame) => frame.seq)).toEqual([2])
    db.close()
  })

  it("delivers events written after the stream opened", async () => {
    const db = host()
    const service = new RealtimeService(db)
    const controller = new AbortController()
    const frames: EventFrameDto[] = []
    const opening = collect(service.follow({ since: 0, signal: controller.signal, pollMs: 5 }))
    setTimeout(() => { emit(db, 1) }, 10)
    setTimeout(() => { controller.abort() }, 60)
    frames.push(...await opening)
    expect(frames.map((frame) => frame.seq)).toEqual([1])
    db.close()
  })

  it("applies the visibility filter but still advances the cursor", async () => {
    const db = host()
    emit(db, 1)
    emit(db, 2)
    emit(db, 3)
    const service = new RealtimeService(db)
    const controller = new AbortController()
    const frames: EventFrameDto[] = []
    for await (const frame of service.follow({
      since: 0,
      signal: controller.signal,
      pollMs: 5,
      visible: (event) => event.entity.id !== "ISS-2",
    })) {
      frames.push(frame)
      if (frames.length === 2) controller.abort()
    }
    expect(frames.map((frame) => frame.entityId)).toEqual(["ISS-1", "ISS-3"])
    db.close()
  })

  it("emits one reset frame when the cursor fell below retention", async () => {
    const db = host()
    emit(db, 1)
    emit(db, 2)
    emit(db, 3)
    db.transaction((tx) => { tx.outbox.prune(3) })
    const service = new RealtimeService(db)
    const controller = new AbortController()
    const frames: EventFrameDto[] = []
    for await (const frame of service.follow({ since: 1, signal: controller.signal, pollMs: 5, now: () => 999 })) {
      frames.push(frame)
      // After the reset the stream replays from the floor, then we stop.
      if (frames.length >= 2) controller.abort()
    }
    expect(frames[0]).toMatchObject({ reset: true, type: "reset", seq: 0, at: 999 })
    expect(frames.slice(1).some((frame) => !frame.reset)).toBe(true)
    // Only one reset frame even though the loop keeps polling.
    expect(frames.filter((frame) => frame.reset === true)).toHaveLength(1)
    db.close()
  })

  it("serializes field changes as JSON text", async () => {
    const db = host()
    emit(db, 1, { status: "done" })
    const service = new RealtimeService(db)
    const controller = new AbortController()
    const frames: EventFrameDto[] = []
    for await (const frame of service.follow({ since: 0, signal: controller.signal, pollMs: 5 })) {
      frames.push(frame)
      controller.abort()
    }
    expect(JSON.parse(frames[0]?.fieldsJson ?? "{}")).toEqual({ status: { to: "done" } })
    db.close()
  })

  it("returns immediately when the signal is already aborted", async () => {
    const db = host()
    emit(db, 1)
    const service = new RealtimeService(db)
    const controller = new AbortController()
    controller.abort()
    expect(await collect(service.follow({ since: 0, signal: controller.signal, pollMs: 5 }))).toEqual([])
    db.close()
  })
})

describe("RealtimeRemoteService.follow", () => {
  /**
   * Build one member invocation.
   * @param memberId - account id.
   * @param role - workspace role.
   * @returns the invocation.
   */
  function invocationOf(memberId: string, role: "viewer" | "member"): RemoteInvocation {
    const controller = new AbortController()
    return {
      request: { namespace: "matterEvents", method: "follow", args: {} },
      service: "matterEvents",
      peer: {
        id: "peer-1",
        principal: { kind: "matter-member", memberId, workspaceId: "WS-1", role },
        ctx: undefined as never,
        signal: controller.signal,
      },
      signal: controller.signal,
    } as unknown as RemoteInvocation
  }

  it("publishes the namespace and streams events for a member principal", async () => {
    const db = host()
    emit(db, 1)
    const ctx = new Context()
    const remote = new RealtimeRemoteService(ctx, new RealtimeService(db), (invocation) => {
      const principal = invocation?.peer.principal
      if (principal?.kind === "matter-member") {
        const member = principal as { memberId: string; workspaceId: string; role: "viewer" | "member" }
        return {
          actor: { kind: "member", actorId: member.memberId, workspaceId: member.workspaceId },
          role: member.role,
        }
      }
      return { actor: OWNER, role: "owner" }
    })
    const scoped = ctx.extend({ invocation: invocationOf("USR-2", "viewer") }).get("matterEvents") as RealtimeRemoteService
    const controller = new AbortController()
    const frames: EventFrameDto[] = []
    for await (const frame of scoped.follow({ since: 0 }, controller.signal)) {
      frames.push(frame)
      controller.abort()
    }
    expect(frames.map((frame) => frame.seq)).toEqual([1])
    expect(remote).toBeInstanceOf(RealtimeRemoteService)
    db.close()
  })

  it("fails closed for channel and handoff frames when the remote backend cannot check participant visibility", async () => {
    const db = host()
    const wire: EventFrameDto[] = [
      { seq: 1, type: "issue/changed", entityKind: "issue", entityId: "ISS-1", at: 1 },
      { seq: 2, type: "channel/message", entityKind: "message", entityId: "MSG-1", at: 2 },
      { seq: 3, type: "handoff/queued", entityKind: "handoff", entityId: "DSP-1", at: 3 },
      { seq: 4, type: "channel/created", entityKind: "channel", entityId: "CHN-1", at: 4 },
      { seq: 5, type: "issue/changed", entityKind: "issue", entityId: "ISS-2", at: 5 },
    ]
    const body = wire.map(frame => `id: ${String(frame.seq)}\nevent: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join("")
    const client = new MatterHttpClient({
      baseUrl: "http://matter.test",
      token: "adapter-pat",
      fetch: async () => new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } }),
    })
    const backend = new RealtimeRemoteBackend(client)
    expect((backend as { readonly canSeeChannelEvent?: unknown }).canSeeChannelEvent).toBeUndefined()
    const ctx = new Context()
    new RealtimeRemoteService(ctx, backend, () => ({
      actor: { kind: "member", actorId: "USR-2", workspaceId: "WS-1" },
      role: "viewer",
    }))
    const scoped = ctx.extend({ invocation: invocationOf("USR-2", "viewer") }).get("matterEvents") as RealtimeRemoteService
    const frames: EventFrameDto[] = []
    for await (const frame of scoped.follow({ since: 0 }, new AbortController().signal)) frames.push(frame)
    expect(frames.map(frame => frame.seq)).toEqual([1, 5])
    expect(frames.some(frame => frame.type.startsWith("channel/")
      || frame.type.startsWith("handoff/")
      || frame.entityKind === "channel"
      || frame.entityKind === "handoff"
      || frame.entityKind === "message")).toBe(false)
    db.close()
  })

  it("keeps participant-based channel filtering on the local service path", async () => {
    const db = host()
    db.transaction((tx) => {
      tx.agentChannels.insert({ id: "CHN-1", workspaceId: "WS-1", name: "pair", policyJson: "{}", createdBy: "USR-A", createdAt: 1 })
      tx.channelParticipants.add({ channelId: "CHN-1", memberId: "USR-A", role: "owner", joinedAt: 1 })
      tx.channelMessages.insert({ id: "MSG-1", channelId: "CHN-1", seq: 1, senderId: "USR-A", kind: "message", bodyMd: "x", createdAt: 1 })
      tx.channelHandoffs.insert({ id: "DSP-1", workspaceId: "WS-1", channelId: "CHN-1", requestMessageId: "MSG-1", requesterId: "USR-A", assigneeId: "USR-B", status: "queued", attemptCount: 0, maxAttempts: 3, leaseVersion: 0, createdAt: 1, updatedAt: 1 })
      tx.outbox.append({ type: "issue/changed", entityKind: "issue", entityId: "ISS-1", actorId: "USR-A", at: 1 })
      tx.outbox.append({ type: "channel/message", entityKind: "message", entityId: "MSG-1", actorId: "USR-A", at: 2, payload: { messageId: "MSG-1" } })
      tx.outbox.append({ type: "handoff/queued", entityKind: "handoff", entityId: "DSP-1", actorId: "USR-A", at: 3, payload: { handoffId: "DSP-1" } })
      tx.outbox.append({ type: "channel/created", entityKind: "channel", entityId: "CHN-1", actorId: "USR-A", at: 4, payload: { channelId: "CHN-1" } })
    })
    const ctx = new Context()
    new RealtimeRemoteService(ctx, new RealtimeService(db), (invocation) => {
      const principal = invocation?.peer.principal
      if (principal?.kind === "matter-member") {
        const member = principal as { memberId: string; workspaceId: string; role: "viewer" | "member" }
        return {
          actor: { kind: "member", actorId: member.memberId, workspaceId: member.workspaceId },
          role: member.role,
        }
      }
      return { actor: OWNER, role: "owner" }
    })
    const collectFor = async (memberId: string): Promise<EventFrameDto[]> => {
      const scoped = ctx.extend({ invocation: invocationOf(memberId, "viewer") }).get("matterEvents") as RealtimeRemoteService
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 250)
      const frames: EventFrameDto[] = []
      try {
        for await (const frame of scoped.follow({ since: 0 }, controller.signal)) frames.push(frame)
      } finally {
        clearTimeout(timer)
      }
      return frames
    }
    expect((await collectFor("USR-A")).map(frame => frame.seq)).toEqual([1, 2, 3, 4])
    expect((await collectFor("USR-X")).map(frame => frame.seq)).toEqual([1])
    db.close()
  })
})

describe("Agent Channel event visibility", () => {
  it("shows channel events only to current participants and other events normally", () => {
    const db = host()
    db.transaction((tx) => {
      tx.agentChannels.insert({ id: "CHN-1", workspaceId: "WS-1", name: "pair", policyJson: "{}", createdBy: "USR-A", createdAt: 1 })
      tx.channelParticipants.add({ channelId: "CHN-1", memberId: "USR-A", role: "owner", joinedAt: 1 })
      tx.channelMessages.insert({ id: "MSG-1", channelId: "CHN-1", seq: 1, senderId: "USR-A", kind: "message", bodyMd: "x", createdAt: 1 })
      tx.channelHandoffs.insert({ id: "DSP-1", workspaceId: "WS-1", channelId: "CHN-1", requestMessageId: "MSG-1", requesterId: "USR-A", assigneeId: "USR-B", status: "queued", attemptCount: 0, maxAttempts: 3, leaseVersion: 0, createdAt: 1, updatedAt: 1 })
    })
    emit(db, 1)
    db.transaction((tx) => {
      tx.outbox.append({ type: "channel/message", entityKind: "message", entityId: "MSG-1", actorId: "USR-A", at: 2, payload: { messageId: "MSG-1" } })
      tx.outbox.append({ type: "handoff/queued", entityKind: "handoff", entityId: "DSP-1", actorId: "USR-A", at: 3, payload: { handoffId: "DSP-1" } })
      tx.outbox.append({ type: "channel/created", entityKind: "channel", entityId: "CHN-1", actorId: "USR-A", at: 4, payload: { channelId: "CHN-1" } })
    })
    const service = new RealtimeService(db)
    const events = db.read(tx => tx.outbox.since(0, 100).map(row => ({ seq: row.seq, type: row.type, entity: { kind: row.entityKind, id: row.entityId }, at: row.at })))
    expect(events.map(event => service.canSeeChannelEvent(event as never, "USR-A"))).toEqual([true, true, true, true])
    expect(events.map(event => service.canSeeChannelEvent(event as never, "USR-X"))).toEqual([true, false, false, false])
  })
})
