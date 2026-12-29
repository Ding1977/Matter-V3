import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, MatterDb } from "@matter/storage"
import {
  answerAsk,
  appendBotTimeline,
  createIssue,
  listBotStates,
  type AppendBotTimelineInput,
} from "../src/index.ts"

const dirs: string[] = []
const owner: ActorContext = { kind: "owner", actorId: "owner", workspaceId: "ws-1" }
const member: ActorContext = { kind: "member", actorId: "mem-1", workspaceId: "ws-1" }
const service: ActorContext = { kind: "service", actorId: "dsh:bot", workspaceId: "ws-1" }

function db(): MatterDb {
  const dir = mkdtempSync(join(tmpdir(), "matter-issue-bot-state-"))
  dirs.push(dir)
  return openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: owner.workspaceId })
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const stateInput = (
  issueId: string,
  overrides: Partial<AppendBotTimelineInput> = {},
): AppendBotTimelineInput => ({
  requestId: `state-${String(Math.random())}`,
  issueId,
  sourceKind: "dsh-bot-state",
  sourceId: `sess:${String(Math.random())}`,
  event: "bots/state",
  actorId: "dsh:bot-1",
  payload: { state: "working", by: "dsh:bot-1", since: 1_000 },
  ...overrides,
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

const askInput = (issueId: string, overrides: Partial<AppendBotTimelineInput> = {}): AppendBotTimelineInput => ({
  requestId: `ask-${String(Math.random())}`,
  issueId,
  sourceKind: "dsh-bot-ask",
  sourceId: "ask-1",
  event: "bots/ask",
  actorId: "dsh:bot-1",
  at: 2_000,
  payload: askPayload,
  ...overrides,
})

describe("bots timeline events", () => {
  it("accepts bots/state, bots/ask, bots/answer and bots/wait from the bot identity", () => {
    const handle = db()
    const issue = createIssue(handle, owner, { requestId: "r1", title: "发版清单", issueType: "task" })
    const state = appendBotTimeline(handle, service, stateInput(issue.id, { payload: { state: "needs_you", by: "dsh:bot-1", since: 1_000 } }))
    expect(state.duplicate).toBe(false)
    expect(state.row.event).toBe("bots/state")
    expect(state.row.uid).toMatch(/^bots:state:/u)

    const ask = appendBotTimeline(handle, service, askInput(issue.id))
    expect(ask.duplicate).toBe(false)
    expect(ask.row.event).toBe("bots/ask")
    expect(ask.row.uid).toBe("bots:ask:ask-1")

    const answer = appendBotTimeline(handle, owner, {
      requestId: "ans-1",
      issueId: issue.id,
      sourceKind: "dsh-bot-answer",
      sourceId: "ask-1",
      event: "bots/answer",
      payload: { askId: "ask-1", choices: ["thu"], by: "owner", at: 3_000 },
    })
    expect(answer.duplicate).toBe(false)
    expect(answer.row.uid).toBe("bots:answer:ask-1")

    const wait = appendBotTimeline(handle, service, {
      requestId: "wait-1",
      issueId: issue.id,
      sourceKind: "dsh-bot-wait",
      sourceId: "sess:wait:1",
      event: "bots/wait",
      payload: { waitingBy: "vela", waitingFor: "CI", since: 4_000 },
    })
    expect(wait.duplicate).toBe(false)
    const rows = handle.read(tx => tx.activity.list("issue", issue.id, 100))
    expect(rows.map(row => row.event)).toEqual(["issue/created", "bots/state", "bots/ask", "bots/answer", "bots/wait"])
    handle.close()
  })

  it("rejects an invalid state, over-long ask fields, an unmatched recommendedKey and a missing answer body", () => {
    const handle = db()
    const issue = createIssue(handle, owner, { requestId: "r1", title: "校验", issueType: "task" })
    const expectInvalid = (input: AppendBotTimelineInput, reason?: string, actor: ActorContext = service): void => {
      expect(() => appendBotTimeline(handle, actor, input)).toThrowError(
        expect.objectContaining({ code: "issue/invalid", ...(reason === undefined ? {} : { details: expect.objectContaining({ reason }) }) }),
      )
    }
    expectInvalid(stateInput(issue.id, { payload: { state: "thinking", by: "dsh:bot-1", since: 1_000 } }))
    expectInvalid(askInput(issue.id, { payload: { ...askPayload, question: "x".repeat(141) } }))
    expectInvalid(askInput(issue.id, { payload: { ...askPayload, options: [{ key: "a", label: "x".repeat(21) }] } }))
    expectInvalid(askInput(issue.id, { payload: { ...askPayload, options: [{ key: "x".repeat(33), label: "ok" }] } }))
    expectInvalid(askInput(issue.id, { payload: { ...askPayload, recommendedKey: "sat" } }), "unknown-option")
    expectInvalid(askInput(issue.id, { payload: { ...askPayload, multi: "yes" } }))
    expectInvalid(askInput(issue.id, { payload: { ...askPayload, askId: "" } }))
    expectInvalid(askInput(issue.id, { payload: { ...askPayload, options: [{ key: "a", label: "一" }, { key: "a", label: "二" }] } }))
    expectInvalid(askInput(issue.id, {
      payload: { ...askPayload, options: Array.from({ length: 5 }, (_, index) => ({ key: `k${String(index)}`, label: `项${String(index)}` })) },
    }))
    expect(appendBotTimeline(handle, service, askInput(issue.id, {
      requestId: "ask-free-1",
      sourceId: "ask-free",
      payload: { askId: "ask-free", question: "想补充什么？", options: [], askFreeText: true, askedBy: "vela", askedAt: 1 },
    })).duplicate).toBe(false)
    expectInvalid({
      requestId: "ans-bad-1",
      issueId: issue.id,
      sourceKind: "dsh-bot-answer",
      sourceId: "ask-1",
      event: "bots/answer",
      payload: { askId: "ask-1", by: "owner", at: 3_000 },
    }, "choices-or-text-required", owner)
    expectInvalid({
      requestId: "ans-bad-2",
      issueId: issue.id,
      sourceKind: "dsh-bot-answer",
      sourceId: "ask-1",
      event: "bots/answer",
      payload: { askId: "ask-1", text: "x".repeat(501), by: "owner", at: 3_000 },
    }, "too-long", owner)
    expectInvalid({
      requestId: "wait-bad",
      issueId: issue.id,
      sourceKind: "dsh-bot-wait",
      sourceId: "sess:wait:1",
      event: "bots/wait",
      payload: { waitingBy: "vela", waitingFor: "" },
    })
    expectInvalid(stateInput(issue.id, { sourceKind: "dsh-bot-state", event: "bots/ask", payload: askPayload }), "source-kind-mismatch")
    handle.close()
  })

  it("keeps bots/ask idempotent by askId and bots/answer owner-only", () => {
    const handle = db()
    const issue = createIssue(handle, owner, { requestId: "r1", title: "幂等", issueType: "task" })
    const first = appendBotTimeline(handle, service, askInput(issue.id))
    const replay = appendBotTimeline(handle, service, askInput(issue.id, { requestId: "ask-replay" }))
    expect(replay.duplicate).toBe(true)
    expect(replay.row.seq).toBe(first.row.seq)

    const answerInput: AppendBotTimelineInput = {
      requestId: "ans-member",
      issueId: issue.id,
      sourceKind: "dsh-bot-answer",
      sourceId: "ask-1",
      event: "bots/answer",
      payload: { askId: "ask-1", choices: ["thu"], by: "mem-1", at: 3_000 },
    }
    for (const actor of [member, service]) {
      expect(() => appendBotTimeline(handle, actor, answerInput)).toThrowError(
        expect.objectContaining({ code: "issue/forbidden" }),
      )
    }
    handle.close()
  })

  it("allows service and member to write bots/state, bots/ask and bots/wait", () => {
    const handle = db()
    const issue = createIssue(handle, owner, { requestId: "r1", title: "写权限", issueType: "task" })
    for (const actor of [service, member]) {
      expect(appendBotTimeline(handle, actor, stateInput(issue.id)).duplicate).toBe(false)
    }
    expect(appendBotTimeline(handle, member, askInput(issue.id)).duplicate).toBe(false)
    expect(appendBotTimeline(handle, member, {
      requestId: "w-1",
      issueId: issue.id,
      sourceKind: "dsh-bot-wait",
      sourceId: "wait-1",
      event: "bots/wait",
      payload: { waitingBy: "vela", waitingFor: "CI" },
    }).duplicate).toBe(false)
    handle.close()
  })
})

describe("answerAsk", () => {
  it("writes the first answer plus bots/state working and refuses later answers as duplicates", () => {
    const handle = db()
    const issue = createIssue(handle, owner, { requestId: "r1", title: "回答", issueType: "task" })
    appendBotTimeline(handle, service, askInput(issue.id))

    const first = answerAsk(handle, owner, {
      requestId: "ans-1",
      issueId: issue.id,
      askId: "ask-1",
      choices: ["thu"],
      text: "顺便更新 changelog",
      at: 5_000,
    })
    expect(first.duplicate).toBe(false)
    expect(first.row.event).toBe("bots/answer")
    expect(first.row.payload).toMatchObject({ askId: "ask-1", choices: ["thu"], text: "顺便更新 changelog", by: "owner", at: 5_000 })

    const rows = handle.read(tx => tx.activity.list("issue", issue.id, 100))
    const states = rows.filter(row => row.event === "bots/state")
    expect(states).toHaveLength(1)
    expect(states[0]?.payload).toMatchObject({ state: "working", by: "owner", since: 5_000 })

    const duplicate = answerAsk(handle, owner, {
      requestId: "ans-2",
      issueId: issue.id,
      askId: "ask-1",
      choices: ["fri"],
      at: 6_000,
    })
    expect(duplicate.duplicate).toBe(true)
    expect(duplicate.row.seq).toBe(first.row.seq)
    expect(duplicate.row.payload).toMatchObject({ choices: ["thu"] })

    const replay = answerAsk(handle, owner, { requestId: "ans-1", issueId: issue.id, askId: "ask-1", text: "ignored" })
    expect(replay.duplicate).toBe(true)
    expect(replay.row.seq).toBe(first.row.seq)

    const all = handle.read(tx => tx.activity.list("issue", issue.id, 100))
    expect(all.filter(row => row.event === "bots/answer")).toHaveLength(1)
    expect(all.filter(row => row.event === "bots/state")).toHaveLength(1)
    handle.close()
  })

  it("rejects non-owner callers, missing asks, and answers without choices or text", () => {
    const handle = db()
    const issue = createIssue(handle, owner, { requestId: "r1", title: "拒绝", issueType: "task" })
    appendBotTimeline(handle, service, askInput(issue.id))
    for (const actor of [member, service]) {
      expect(() => answerAsk(handle, actor, { requestId: "a", issueId: issue.id, askId: "ask-1", choices: ["thu"] }))
        .toThrowError(expect.objectContaining({ code: "issue/forbidden" }))
    }
    expect(() => answerAsk(handle, owner, { requestId: "b", issueId: issue.id, askId: "ask-404", choices: ["thu"] }))
      .toThrowError(expect.objectContaining({ code: "issue/invalid", details: expect.objectContaining({ field: "askId", reason: "ask-not-found" }) }))
    expect(() => answerAsk(handle, owner, { requestId: "c", issueId: issue.id, askId: "ask-1" }))
      .toThrowError(expect.objectContaining({ code: "issue/invalid", details: expect.objectContaining({ field: "text", reason: "choices-or-text-required" }) }))
    expect(() => answerAsk(handle, owner, { requestId: "d", issueId: issue.id, askId: "ask-1", text: "x".repeat(501) }))
      .toThrowError(expect.objectContaining({ code: "issue/invalid", details: expect.objectContaining({ field: "text", reason: "too-long" }) }))
    expect(() => answerAsk(handle, owner, { requestId: "e", issueId: issue.id, askId: "ask-1", text: "   " }))
      .toThrowError(expect.objectContaining({ code: "issue/invalid" }))
    handle.close()
  })
})

describe("listBotStates", () => {
  it("aggregates the latest state and the newest unanswered ask per issue, newest activity first", () => {
    const handle = db()
    const one = createIssue(handle, owner, { requestId: "r1", title: "发版清单", issueType: "task" })
    const two = createIssue(handle, owner, { requestId: "r2", title: "修复登录", issueType: "task" })
    const idle = createIssue(handle, owner, { requestId: "r3", title: "没有 bot 事件", issueType: "task" })
    void idle

    appendBotTimeline(handle, service, stateInput(one.id, { at: 1_000, payload: { state: "working", by: "vela", since: 1_000 } }))
    appendBotTimeline(handle, service, stateInput(one.id, { at: 2_000, payload: { state: "needs_you", by: "vela", since: 2_000 } }))
    appendBotTimeline(handle, service, askInput(one.id, { at: 2_000 }))
    appendBotTimeline(handle, service, askInput(one.id, {
      requestId: "ask-2-req",
      sourceId: "ask-2",
      at: 2_500,
      payload: { ...askPayload, askId: "ask-2", question: "要带 changelog 吗？", options: [{ key: "yes", label: "要" }, { key: "no", label: "不用" }], recommendedKey: "yes" },
    }))
    answerAsk(handle, owner, { requestId: "ans-1", issueId: one.id, askId: "ask-2", choices: ["yes"], at: 3_000 })
    appendBotTimeline(handle, service, stateInput(one.id, { at: 3_000, payload: { state: "working", by: "vela", since: 3_000 } }))

    appendBotTimeline(handle, service, stateInput(two.id, { at: 4_000, payload: { state: "reviewing", by: "linmo", since: 4_000 } }))
    appendBotTimeline(handle, service, {
      requestId: "step-1",
      issueId: two.id,
      sourceKind: "dsh-todo",
      sourceId: "sess:1:0",
      event: "bots/step",
      payload: { sourceKind: "dsh-todo", sourceId: "sess:1:0", content: "x", status: "active", sessionId: "s", seq: 1, index: 0, at: 4_000 },
    })

    const states = listBotStates(handle, owner.workspaceId)
    expect(states.map(entry => entry.issueId)).toEqual([two.id, one.id])
    expect(states[0]).toMatchObject({
      issueId: two.id,
      issueTitle: "修复登录",
      state: "reviewing",
      since: 4_000,
      actorId: "dsh:bot-1",
    })
    expect(states[0]?.ask).toBeUndefined()

    // ask-2 was answered, ask-1 is still open, and the latest state is working.
    expect(states[1]).toMatchObject({
      issueId: one.id,
      issueTitle: "发版清单",
      state: "working",
      since: 3_000,
      actorId: "dsh:bot-1",
      ask: {
        askId: "ask-1",
        question: "周四还是周五发版？",
        options: [{ key: "thu", label: "周四" }, { key: "fri", label: "周五" }],
        recommendedKey: "thu",
        multi: false,
        askFreeText: true,
        askedAt: 2_000,
        askedBy: "vela",
      },
    })
    expect(listBotStates(handle, owner.workspaceId, { limit: 1 })).toHaveLength(1)
    handle.close()
  })

  it("returns an empty list when no issue has bot activity", () => {
    const handle = db()
    createIssue(handle, owner, { requestId: "r1", title: "空", issueType: "task" })
    expect(listBotStates(handle, owner.workspaceId)).toEqual([])
    handle.close()
  })
})
