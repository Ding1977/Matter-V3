import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Context } from "@deepseek-ai/cordis"
import type { RemoteError } from "@deepseek-ai/dsh-typert-protocol"
import { afterEach, describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, ActivityRow, MatterDb } from "@matter/storage"
import { activityKindOf, IssueRemoteService, IssueService, toIssueActivityDto } from "../src/index.ts"

const dirs: string[] = []
const owner: ActorContext = { kind: "owner", actorId: "owner", workspaceId: "ws-1" }
const ownerCaller = { actor: owner }
const memberCaller = { actor: { kind: "member", actorId: "USR-2", workspaceId: "ws-1" } as ActorContext }
const serviceCaller = { actor: { kind: "service", actorId: "dsh:bot", workspaceId: "ws-1" } as ActorContext }

function db(): MatterDb {
  const dir = mkdtempSync(join(tmpdir(), "matter-issue-bot-state-controller-"))
  dirs.push(dir)
  return openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: owner.workspaceId })
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const askPayload = {
  askId: "ask-1",
  question: "周四还是周五发版？",
  options: [{ key: "thu", label: "周四" }, { key: "fri", label: "周五" }],
  recommendedKey: "thu",
  multi: false,
  askFreeText: true,
  askedBy: "vela",
  askedAt: 2_000,
}

/**
 * Build one service plus an issue carrying a bot ask and state.
 * @returns the service, database, issue id and clock.
 */
function seeded(): { readonly db: MatterDb; readonly service: IssueService; readonly issueId: string; readonly setNow: (value: number) => void } {
  const handle = db()
  let now = 5_000
  const service = new IssueService(handle, () => now)
  const issue = service.create(ownerCaller, { requestId: "r1", title: "发版清单", issueType: "task" })
  service.appendBotTimeline(serviceCaller, {
    requestId: "state-1",
    issueId: issue.id,
    sourceKind: "dsh-bot-state",
    sourceId: "sess:state:1",
    event: "bots/state",
    actorId: "dsh:bot-1",
    at: 1_000,
    payload: { state: "needs_you", by: "vela", since: 1_000 } as never,
  })
  service.appendBotTimeline(serviceCaller, {
    requestId: "ask-1",
    issueId: issue.id,
    sourceKind: "dsh-bot-ask",
    sourceId: "ask-1",
    event: "bots/ask",
    actorId: "dsh:bot-1",
    at: 2_000,
    payload: askPayload as never,
  })
  return { db: handle, service, issueId: issue.id, setNow: (value: number) => { now = value } }
}

describe("activity kind normalization", () => {
  const row = (event: string, payload?: unknown): ActivityRow => ({
    seq: 1,
    entityKind: "issue",
    entityId: "ISS-1",
    event,
    actorId: "dsh:bot-1",
    at: 1_000,
    uid: `${event}:1`,
    ...(payload === undefined ? {} : { payload }),
  })

  it("maps events onto normalized kinds and keeps eventType", () => {
    expect(activityKindOf("comment/created")).toBe("comment")
    expect(activityKindOf("bots/ask")).toBe("ask")
    expect(activityKindOf("bots/wait")).toBe("wait")
    expect(activityKindOf("bots/worker-start")).toBe("worker-start")
    expect(activityKindOf("bots/worker-finish")).toBe("worker-finish")
    for (const event of ["bots/state", "bots/answer", "bots/step", "bots/report", "issue/created"]) {
      expect(activityKindOf(event)).toBe("event")
    }
    const item = toIssueActivityDto(row("bots/state", { state: "needs_you", by: "vela", since: 1_000 }))
    expect(item).toMatchObject({ kind: "event", eventType: "bots/state" })
  })

  it("folds a bots/ask payload into the ask card shape and marks it answered from a bots/answer", () => {
    const item = toIssueActivityDto(row("bots/ask", askPayload))
    expect(item.kind).toBe("ask")
    expect(item.eventType).toBe("bots/ask")
    expect(JSON.parse(item.payloadJson ?? "{}")).toMatchObject({
      question: "周四还是周五发版？",
      steps: [{ question: "周四", recommended: true }, { question: "周五" }],
      total: 1,
      answeredCount: 0,
      state: "open",
      askId: "ask-1",
    })
    const answered = toIssueActivityDto(row("bots/ask", askPayload), undefined, askId =>
      askId === "ask-1" ? { askId: "ask-1", choices: ["thu"], text: "尽快", by: "owner", at: 3_000 } : undefined)
    const payload = JSON.parse(answered.payloadJson ?? "{}") as { steps: Array<{ question: string; answer?: string }>; total: number; answeredCount: number; state: string; answer?: string }
    expect(payload).toMatchObject({ total: 1, answeredCount: 1, state: "answered", answer: "周四、尽快" })
    expect(payload.steps[0]).toMatchObject({ question: "周四", recommended: true, answer: "周四" })
    expect(payload.steps.some(step => step.answer === "尽快")).toBe(true)
  })
})

describe("IssueService bot state and ask", () => {
  it("normalizes bots/ask into kind ask with the ask-card payload, and answered asks fold as answered", () => {
    const { db, service, issueId } = seeded()
    const page = service.getActivity(ownerCaller, { issueId, limit: 10 })
    expect(page.items.map(item => [item.eventType, item.kind])).toEqual([
      ["bots/ask", "ask"],
      ["bots/state", "event"],
      ["issue/created", "event"],
    ])
    const askItem = page.items[0]
    expect(askItem).toMatchObject({ source: "matter", kind: "ask", eventType: "bots/ask", actorId: "dsh:bot-1" })
    expect(JSON.parse(askItem?.payloadJson ?? "{}")).toMatchObject({
      question: "周四还是周五发版？",
      steps: [
        { question: "周四", recommended: true },
        { question: "周五" },
      ],
      total: 1,
      answeredCount: 0,
      state: "open",
      askId: "ask-1",
    })

    const answered = service.answerAsk(ownerCaller, {
      requestId: "ans-1",
      issueId,
      askId: "ask-1",
      choices: ["thu"],
      text: "顺便更新 changelog",
    })
    expect(answered).toMatchObject({ ok: true, answeredAt: 5_000, duplicate: false })
    const after = service.getActivity(ownerCaller, { issueId, limit: 10 })
    expect(after.items.map(item => [item.eventType, item.kind])).toEqual([
      ["bots/state", "event"],
      ["bots/answer", "event"],
      ["bots/ask", "ask"],
      ["bots/state", "event"],
      ["issue/created", "event"],
    ])
    const folded = after.items.find(item => item.eventType === "bots/ask")
    const foldedPayload = JSON.parse(folded?.payloadJson ?? "{}") as {
      steps: Array<{ question: string; answer?: string; recommended?: boolean }>
      total: number
      answeredCount: number
      state: string
      answer?: string
    }
    expect(foldedPayload).toMatchObject({ total: 1, answeredCount: 1, state: "answered", answer: "周四、顺便更新 changelog" })
    expect(foldedPayload.steps[0]).toMatchObject({ question: "周四", recommended: true, answer: "周四" })
    expect(foldedPayload.steps.some(step => step.answer === "顺便更新 changelog")).toBe(true)
    db.close()
  })

  it("reopens an ask id reused after an answer in getActivity and listBotStates", () => {
    const { db, service, issueId, setNow } = seeded()
    const first = service.answerAsk(ownerCaller, { requestId: "ans-1", issueId, askId: "ask-1", choices: ["thu"] })
    expect(first).toMatchObject({ ok: true, duplicate: false })
    setNow(6_000)
    service.appendBotTimeline(serviceCaller, {
      requestId: "ask-2",
      issueId,
      sourceKind: "dsh-bot-ask",
      sourceId: "ask-1",
      event: "bots/ask",
      actorId: "dsh:bot-1",
      at: 6_000,
      payload: { ...askPayload, question: "改到周五？", recommendedKey: "fri" } as never,
    })
    const states = service.listBotStates(ownerCaller)
    expect(states[0]?.ask).toMatchObject({ askId: "ask-1", question: "改到周五？", recommendedKey: "fri" })
    expect(states[0]?.actorId).toBe("dsh:bot-1")

    const page = service.getActivity(ownerCaller, { issueId, limit: 10 })
    const asks = page.items.filter(item => item.eventType === "bots/ask").map(item => JSON.parse(item.payloadJson ?? "{}") as { question: string; state: string; answeredCount: number; answer?: string })
    expect(asks).toEqual([
      expect.objectContaining({ question: "改到周五？", state: "open", answeredCount: 0 }),
      expect.objectContaining({ question: "周四还是周五发版？", state: "answered", answeredCount: 1, answer: "周四" }),
    ])
    const second = service.answerAsk(ownerCaller, { requestId: "ans-2", issueId, askId: "ask-1", choices: ["fri"] })
    expect(second).toMatchObject({ ok: true, duplicate: false })
    const after = service.getActivity(ownerCaller, { issueId, limit: 10 })
    const answered = after.items.filter(item => item.eventType === "bots/ask").map(item => JSON.parse(item.payloadJson ?? "{}") as { question: string; state: string; answer?: string })
    expect(answered.map(payload => [payload.question, payload.state, payload.answer])).toEqual([
      ["改到周五？", "answered", "周五"],
      ["周四还是周五发版？", "answered", "周四"],
    ])
    expect(service.listBotStates(ownerCaller)[0]?.ask).toBeUndefined()
    db.close()
  })

  it("rejects answer choices outside the ask options, too many single-select choices and free text when disallowed", () => {
    const { db, service, issueId } = seeded()
    expect(() => service.answerAsk(ownerCaller, { requestId: "bad-1", issueId, askId: "ask-1", choices: ["sat"] }))
      .toThrowError(expect.objectContaining({ code: "issue/invalid", details: expect.objectContaining({ field: "choices", reason: "unknown-option" }) }))
    expect(() => service.answerAsk(ownerCaller, { requestId: "bad-2", issueId, askId: "ask-1", choices: ["thu", "fri"] }))
      .toThrowError(expect.objectContaining({ code: "issue/invalid", details: expect.objectContaining({ field: "choices", reason: "too-many" }) }))
    const noText = seeded()
    noText.service.appendBotTimeline(serviceCaller, {
      requestId: "ask-notext",
      issueId: noText.issueId,
      sourceKind: "dsh-bot-ask",
      sourceId: "ask-2",
      event: "bots/ask",
      actorId: "dsh:bot-1",
      at: 2_500,
      payload: { ...askPayload, askId: "ask-2", askFreeText: false } as never,
    })
    expect(() => noText.service.answerAsk(ownerCaller, { requestId: "bad-3", issueId: noText.issueId, askId: "ask-2", text: "写点" }))
      .toThrowError(expect.objectContaining({ code: "issue/invalid", details: expect.objectContaining({ field: "text", reason: "free-text-not-allowed" }) }))
    noText.db.close()
    db.close()
  })

  it("maps bots/wait to kind wait and bots/worker-* to their worker kinds", () => {
    const { db, service, issueId } = seeded()
    service.appendBotTimeline(serviceCaller, {
      requestId: "wait-1",
      issueId,
      sourceKind: "dsh-bot-wait",
      sourceId: "sess:wait:1",
      event: "bots/wait",
      payload: { waitingBy: "vela", waitingFor: "CI", since: 3_000 } as never,
    })
    service.appendBotTimeline(serviceCaller, {
      requestId: "ws-1",
      issueId,
      sourceKind: "dsh-bot-wait",
      sourceId: "sess:ws:1",
      event: "bots/wait",
      payload: { waitingBy: "vela", waitingFor: "PR 评审" } as never,
    })
    const page = service.getActivity(ownerCaller, { issueId, limit: 10 })
    const waits = page.items.filter(item => item.eventType === "bots/wait")
    expect(waits.map(item => item.kind)).toEqual(["wait", "wait"])
    expect(JSON.parse(waits[1]?.payloadJson ?? "{}")).toMatchObject({ waitingBy: "vela", waitingFor: "CI", since: 3_000 })
    expect(JSON.parse(waits[0]?.payloadJson ?? "{}")).toMatchObject({ waitingBy: "vela", waitingFor: "PR 评审" })
    db.close()
  })

  it("refuses non-owner answerAsk callers and reports duplicate answers as ask-already-answered", () => {
    const { db, service, issueId } = seeded()
    for (const caller of [memberCaller, serviceCaller]) {
      expect(() => service.answerAsk(caller, { requestId: "ans-x", issueId, askId: "ask-1", choices: ["thu"] }))
        .toThrowError(expect.objectContaining({ code: "issue/forbidden" }))
    }
    expect(() => service.answerAsk(ownerCaller, { requestId: "ans-missing", issueId, askId: "ask-404", choices: ["thu"] }))
      .toThrowError(expect.objectContaining({ code: "issue/invalid" }))

    const first = service.answerAsk(ownerCaller, { requestId: "ans-1", issueId, askId: "ask-1", choices: ["thu"] })
    expect(first).toEqual({ ok: true, answeredAt: 5_000, duplicate: false })
    const duplicate = service.answerAsk(ownerCaller, { requestId: "ans-2", issueId, askId: "ask-1", choices: ["fri"] })
    expect(duplicate).toEqual({ ok: false, code: "ask-already-answered", answeredAt: 5_000, duplicate: true })
    db.close()
  })

  it("returns ok:true duplicate:true for a same-requestId retry and ask-already-answered for another request", () => {
    const handle = db()
    // Use the real clock so the idempotency entry stored by the sqlite store is not treated as expired.
    const service = new IssueService(handle)
    const issue = service.create(ownerCaller, { requestId: "r1", title: "发版清单", issueType: "task" })
    service.appendBotTimeline(serviceCaller, {
      requestId: "ask-1",
      issueId: issue.id,
      sourceKind: "dsh-bot-ask",
      sourceId: "ask-1",
      event: "bots/ask",
      actorId: "dsh:bot-1",
      payload: askPayload as never,
    })
    const first = service.answerAsk(ownerCaller, { requestId: "ans-same", issueId: issue.id, askId: "ask-1", choices: ["thu"] })
    expect(first).toMatchObject({ ok: true, duplicate: false, answeredAt: expect.any(Number) })
    const retry = service.answerAsk(ownerCaller, { requestId: "ans-same", issueId: issue.id, askId: "ask-1", choices: ["fri"] })
    expect(retry).toEqual({ ok: true, answeredAt: first.answeredAt, duplicate: true })
    const other = service.answerAsk(ownerCaller, { requestId: "ans-other", issueId: issue.id, askId: "ask-1", choices: ["fri"] })
    expect(other).toEqual({ ok: false, code: "ask-already-answered", answeredAt: first.answeredAt, duplicate: true })
    handle.close()
  })

  it("still answers and dedupes asks after more than 10,000 earlier activity rows", () => {
    const { db, service, issueId, setNow } = seeded()
    db.transaction((tx) => {
      for (let index = 0; index < 10_050; index += 1) {
        tx.activity.append({
          entityKind: "issue",
          entityId: issueId,
          event: "comment/created",
          actorId: "mem-1",
          at: 1_000 + index,
          uid: `comment:${String(index)}`,
          payload: { commentId: `c-${String(index)}` },
        })
      }
    })
    setNow(20_000)
    const late = service.appendBotTimeline(serviceCaller, {
      requestId: "ask-late",
      issueId,
      sourceKind: "dsh-bot-ask",
      sourceId: "ask-late",
      event: "bots/ask",
      actorId: "dsh:bot-1",
      at: 20_000,
      payload: { ...askPayload, askId: "ask-late", question: "窗口外的问题？" } as never,
    })
    expect(late.duplicate).toBe(false)
    const replay = service.appendBotTimeline(serviceCaller, {
      requestId: "ask-late-replay",
      issueId,
      sourceKind: "dsh-bot-ask",
      sourceId: "ask-late",
      event: "bots/ask",
      actorId: "dsh:bot-1",
      at: 20_100,
      payload: { ...askPayload, askId: "ask-late", question: "窗口外的问题？" } as never,
    })
    expect(replay.duplicate).toBe(true)
    expect(replay.item.seq).toBe(late.item.seq)
    const states = service.listBotStates(ownerCaller)
    expect(states.find(entry => entry.issueId === issueId)?.ask).toMatchObject({ askId: "ask-late", question: "窗口外的问题？" })
    const answered = service.answerAsk(ownerCaller, { requestId: "ans-late", issueId, askId: "ask-late", choices: ["thu"] })
    expect(answered).toEqual({ ok: true, answeredAt: 20_000, duplicate: false })
    expect(service.listBotStates(ownerCaller).find(entry => entry.issueId === issueId)?.ask).toBeUndefined()
    db.close()
  })

  it("treats only the deployment owner role as owner on the standalone caller shape", () => {
    const { db, service, issueId } = seeded()
    const standaloneOwner = { actor: { kind: "member", actorId: "USR-1", workspaceId: "ws-1" } as ActorContext, role: "owner" as const }
    const result = service.answerAsk(standaloneOwner, { requestId: "ans-sa", issueId, askId: "ask-1", text: "周五" })
    expect(result).toEqual({ ok: true, answeredAt: 5_000, duplicate: false })
    const rows = db.read(tx => tx.activity.list("issue", issueId, 100))
    const answers = rows.filter(row => row.event === "bots/answer")
    expect(answers).toHaveLength(1)
    expect(answers[0]?.actorId).toBe("USR-1")
    expect(answers[0]?.payload).toMatchObject({ askId: "ask-1", text: "周五", by: "USR-1" })
    expect(rows.some(row => row.event === "bots/state" && (row.payload as { state?: string }).state === "working")).toBe(true)
    const standaloneMember = { actor: { kind: "member", actorId: "USR-2", workspaceId: "ws-1" } as ActorContext, role: "member" as const }
    expect(() => service.answerAsk(standaloneMember, { requestId: "ans-m", issueId, askId: "ask-1", text: "x" }))
      .toThrowError(expect.objectContaining({ code: "issue/forbidden" }))
    db.close()
  })

  it("aggregates bot states per issue with the unanswered ask and the latest state", () => {
    const { db, service, issueId, setNow } = seeded()
    const other = service.create(ownerCaller, { requestId: "r2", title: "修复登录", issueType: "task" })
    setNow(6_000)
    service.appendBotTimeline(serviceCaller, {
      requestId: "state-2",
      issueId: other.id,
      sourceKind: "dsh-bot-state",
      sourceId: "sess:state:2",
      event: "bots/state",
      actorId: "dsh:bot-2",
      at: 6_000,
      payload: { state: "working", by: "linmo", since: 6_000 } as never,
    })
    const states = service.listBotStates(ownerCaller)
    expect(states.map(entry => entry.issueId)).toEqual([other.id, issueId])
    expect(states[0]).toMatchObject({ issueId: other.id, issueTitle: "修复登录", state: "working", since: 6_000, actorId: "dsh:bot-2" })
    expect(states[1]).toMatchObject({
      issueId,
      issueTitle: "发版清单",
      state: "needs_you",
      since: 1_000,
      actorId: "dsh:bot-1",
      ask: { askId: "ask-1", question: "周四还是周五发版？", recommendedKey: "thu", askedBy: "vela", askedAt: 2_000 },
    })
    expect(states[1]?.ask?.options).toEqual([{ key: "thu", label: "周四" }, { key: "fri", label: "周五" }])
    expect(service.listBotStates(ownerCaller, { limit: 1 })).toHaveLength(1)
    db.close()
  })
})

describe("IssueRemoteService bot state endpoints", () => {
  function remoteOf(service: IssueService, caller: ActorContext = owner): { readonly ctx: Context; readonly remote: IssueRemoteService } {
    const ctx = new Context()
    return { ctx, remote: new IssueRemoteService(ctx, service, () => caller) }
  }

  it("exposes answerAsk and listBotStates over the Remote surface", async () => {
    const { db, service, issueId } = seeded()
    const { remote } = remoteOf(service)
    const states = await remote.listBotStates()
    expect(states).toEqual([
      expect.objectContaining({
        issueId,
        issueTitle: "发版清单",
        state: "needs_you",
        since: 1_000,
        ask: expect.objectContaining({ askId: "ask-1", question: "周四还是周五发版？" }),
      }),
    ])
    const answered = await remote.answerAsk({ requestId: "ans-r-1", issueId, askId: "ask-1", choices: ["thu"] })
    expect(answered).toEqual({ ok: true, answeredAt: 5_000, duplicate: false })
    const duplicate = await remote.answerAsk({ requestId: "ans-r-2", issueId, askId: "ask-1", choices: ["fri"] })
    expect(duplicate).toEqual({ ok: false, code: "ask-already-answered", answeredAt: 5_000, duplicate: true })
    const after = await remote.listBotStates()
    expect(after[0]?.ask).toBeUndefined()
    expect(after[0]?.state).toBe("working")
    db.close()
  })

  it("maps a non-owner answerAsk to issue/forbidden and a missing ask to issue/invalid", async () => {
    const { db, service, issueId } = seeded()
    const { remote } = remoteOf(service, memberCaller.actor)
    const forbidden = await remote.answerAsk({ requestId: "ans-r-3", issueId, askId: "ask-1", choices: ["thu"] })
      .then(() => undefined, (thrown: RemoteError<"issue/forbidden">) => thrown)
    expect(forbidden?.code).toBe("issue/forbidden")
    const ownerRemote = remoteOf(service).remote
    const invalid = await ownerRemote.answerAsk({ requestId: "ans-r-4", issueId, askId: "ask-404", choices: ["thu"] })
      .then(() => undefined, (thrown: RemoteError<"issue/invalid">) => thrown)
    expect(invalid?.code).toBe("issue/invalid")
    expect(invalid?.details).toMatchObject({ field: "askId", reason: "ask-not-found" })
    db.close()
  })
})
