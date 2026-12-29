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
    expect(ask.row.uid).toBe(`bots:ask:${issue.id}:ask-1`)

    const answer = appendBotTimeline(handle, owner, {
      requestId: "ans-1",
      issueId: issue.id,
      sourceKind: "dsh-bot-answer",
      sourceId: "ask-1",
      event: "bots/answer",
      payload: { askId: "ask-1", choices: ["thu"], by: "owner", at: 3_000 },
    })
    expect(answer.duplicate).toBe(false)
    expect(answer.row.uid).toBe(`bots:answer:${issue.id}:ask-1`)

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
    expectInvalid(askInput(issue.id, { payload: { askId: "ask-no-options", question: "缺 options？", askedAt: 1 } }), "must-be-array")
    expectInvalid(askInput(issue.id, { payload: { ...askPayload, askedAt: "soon" } }), "invalid")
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
    expect(states[0]?.payload).toMatchObject({ state: "working", by: "owner", since: 5_000, reason: "answer" })

    const duplicate = answerAsk(handle, owner, {
      requestId: "ans-2",
      issueId: issue.id,
      askId: "ask-1",
      choices: ["fri"],
      at: 6_000,
    })
    expect(duplicate.duplicate).toBe(true)
    expect(duplicate.replayed).toBe(false)
    expect(duplicate.row.seq).toBe(first.row.seq)
    expect(duplicate.row.payload).toMatchObject({ choices: ["thu"] })
    // Retrying the losing requestId still reports the other request's answer, not a replay.
    const duplicateRetry = answerAsk(handle, owner, { requestId: "ans-2", issueId: issue.id, askId: "ask-1", choices: ["fri"], at: 6_100 })
    expect(duplicateRetry.duplicate).toBe(true)
    expect(duplicateRetry.replayed).toBe(false)
    expect(duplicateRetry.row.seq).toBe(first.row.seq)

    const replay = answerAsk(handle, owner, { requestId: "ans-1", issueId: issue.id, askId: "ask-1", text: "ignored" })
    expect(replay.duplicate).toBe(true)
    expect(replay.row.seq).toBe(first.row.seq)

    const all = handle.read(tx => tx.activity.list("issue", issue.id, 100))
    expect(all.filter(row => row.event === "bots/answer")).toHaveLength(1)
    expect(all.filter(row => row.event === "bots/state")).toHaveLength(1)
    handle.close()
  })

  it("marks a same-requestId retry as replayed while a different requestId reports duplicate", () => {
    const handle = db()
    const issue = createIssue(handle, owner, { requestId: "r1", title: "重放", issueType: "task" })
    appendBotTimeline(handle, service, askInput(issue.id))
    const now = Date.now()
    const first = answerAsk(handle, owner, { requestId: "ans-replay", issueId: issue.id, askId: "ask-1", choices: ["thu"], at: now })
    expect(first).toMatchObject({ duplicate: false, replayed: false })
    const replay = answerAsk(handle, owner, { requestId: "ans-replay", issueId: issue.id, askId: "ask-1", choices: ["fri"], at: now + 1 })
    expect(replay).toMatchObject({ duplicate: true, replayed: true })
    expect(replay.row.seq).toBe(first.row.seq)
    expect(replay.row.payload).toMatchObject({ choices: ["thu"] })
    const other = answerAsk(handle, owner, { requestId: "ans-other", issueId: issue.id, askId: "ask-1", choices: ["fri"], at: now + 2 })
    expect(other).toMatchObject({ duplicate: true, replayed: false })
    expect(other.row.seq).toBe(first.row.seq)
    // Retrying the losing requestId also stays a non-replay duplicate.
    const otherRetry = answerAsk(handle, owner, { requestId: "ans-other", issueId: issue.id, askId: "ask-1", choices: ["fri"], at: now + 3 })
    expect(otherRetry).toMatchObject({ duplicate: true, replayed: false })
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

describe("ask scoping and occurrence semantics", () => {
  it("isolates bots/ask and bots/answer uids per issue so the same askId on two issues never collides", () => {
    const handle = db()
    const a = createIssue(handle, owner, { requestId: "r1", title: "工单 A", issueType: "task" })
    const b = createIssue(handle, owner, { requestId: "r2", title: "工单 B", issueType: "task" })
    const askA = appendBotTimeline(handle, service, askInput(a.id))
    const askB = appendBotTimeline(handle, service, askInput(b.id))
    expect(askA.duplicate).toBe(false)
    expect(askB.duplicate).toBe(false)
    expect(askB.row.entityId).toBe(b.id)
    expect(askA.row.uid).not.toBe(askB.row.uid)

    const states = listBotStates(handle, owner.workspaceId)
    expect(states).toHaveLength(2)
    expect(states.map(entry => [entry.issueId, entry.ask?.askId])).toEqual([
      [b.id, "ask-1"],
      [a.id, "ask-1"],
    ])

    const ansA = answerAsk(handle, owner, { requestId: "ans-a", issueId: a.id, askId: "ask-1", choices: ["thu"], at: 3_000 })
    expect(ansA.duplicate).toBe(false)
    expect(ansA.row.entityId).toBe(a.id)
    // Answering A leaves B's ask open and answerable.
    const afterA = listBotStates(handle, owner.workspaceId)
    expect(afterA.find(entry => entry.issueId === a.id)?.ask).toBeUndefined()
    expect(afterA.find(entry => entry.issueId === b.id)?.ask?.askId).toBe("ask-1")

    const ansB = answerAsk(handle, owner, { requestId: "ans-b", issueId: b.id, askId: "ask-1", choices: ["fri"], at: 4_000 })
    expect(ansB.duplicate).toBe(false)
    expect(ansB.row.entityId).toBe(b.id)
    expect(ansB.row.uid).not.toBe(ansA.row.uid)
    expect((ansB.row.payload as { choices?: string[] }).choices).toEqual(["fri"])
    expect(listBotStates(handle, owner.workspaceId).every(entry => entry.ask === undefined)).toBe(true)
    handle.close()
  })

  it("treats only an answer written after the latest ask as sealing it, so a reused askId can be asked and answered again", () => {
    const handle = db()
    const issue = createIssue(handle, owner, { requestId: "r1", title: "复用 askId", issueType: "task" })
    const firstAsk = appendBotTimeline(handle, service, askInput(issue.id, { at: 2_000 }))
    expect(firstAsk.duplicate).toBe(false)

    // A replay of the same ask while it is unanswered is still a duplicate.
    const replay = appendBotTimeline(handle, service, askInput(issue.id, { requestId: "ask-replay", at: 2_100 }))
    expect(replay.duplicate).toBe(true)
    expect(replay.row.seq).toBe(firstAsk.row.seq)

    const firstAnswer = answerAsk(handle, owner, {
      requestId: "ans-1", issueId: issue.id, askId: "ask-1", choices: ["thu"], at: 3_000,
    })
    expect(firstAnswer.duplicate).toBe(false)
    expect(listBotStates(handle, owner.workspaceId)[0]?.ask).toBeUndefined()

    // Reusing ask-1 after it was answered starts a new open ask.
    const secondAsk = appendBotTimeline(handle, service, askInput(issue.id, {
      requestId: "ask-new",
      at: 4_000,
      payload: { ...askPayload, question: "改到周五？", recommendedKey: "fri" },
    }))
    expect(secondAsk.duplicate).toBe(false)
    expect(secondAsk.row.seq).toBeGreaterThan(firstAsk.row.seq)
    expect(secondAsk.row.uid).toBe(`bots:ask:${issue.id}:ask-1:2`)
    const open = listBotStates(handle, owner.workspaceId)[0]
    expect(open?.ask).toMatchObject({ askId: "ask-1", question: "改到周五？", recommendedKey: "fri" })

    const secondAnswer = answerAsk(handle, owner, {
      requestId: "ans-2", issueId: issue.id, askId: "ask-1", choices: ["fri"], at: 5_000,
    })
    expect(secondAnswer.duplicate).toBe(false)
    expect(secondAnswer.row.seq).toBeGreaterThan(secondAsk.row.seq)
    expect(secondAnswer.row.uid).toBe(`bots:answer:${issue.id}:ask-1:2`)
    expect((secondAnswer.row.payload as { choices?: string[] }).choices).toEqual(["fri"])
    expect(listBotStates(handle, owner.workspaceId)[0]?.ask).toBeUndefined()

    // Answering the now-answered occurrence again is a duplicate of the second answer.
    const thirdAnswer = answerAsk(handle, owner, {
      requestId: "ans-3", issueId: issue.id, askId: "ask-1", choices: ["thu"], at: 6_000,
    })
    expect(thirdAnswer.duplicate).toBe(true)
    expect(thirdAnswer.row.seq).toBe(secondAnswer.row.seq)

    // A third ask occurrence is answerable and gets its own state row rather than
    // being swallowed by the earlier occurrence's answer or state uid.
    const thirdAsk = appendBotTimeline(handle, service, askInput(issue.id, {
      requestId: "ask-new-3", at: 7_000, payload: { ...askPayload, question: "第三次问？" },
    }))
    expect(thirdAsk.duplicate).toBe(false)
    expect(listBotStates(handle, owner.workspaceId)[0]?.ask?.question).toBe("第三次问？")
    const fourthAnswer = answerAsk(handle, owner, {
      requestId: "ans-4", issueId: issue.id, askId: "ask-1", choices: ["thu"], at: 8_000,
    })
    expect(fourthAnswer.duplicate).toBe(false)
    expect(fourthAnswer.row.uid).toBe(`bots:answer:${issue.id}:ask-1:3`)
    expect(listBotStates(handle, owner.workspaceId)[0]?.ask).toBeUndefined()
    const states = handle.read(tx => tx.activity.list("issue", issue.id, 100)).filter(row => row.event === "bots/state")
    expect(states).toHaveLength(3)
    expect(states.map(row => row.uid)).toEqual([
      `bots:state:${issue.id}:ask-1:answer`,
      `bots:state:${issue.id}:ask-1:answer:2`,
      `bots:state:${issue.id}:ask-1:answer:3`,
    ])
    handle.close()
  })

  it("only counts the latest ask per askId and ignores older answers when a newer ask exists", () => {
    const handle = db()
    const issue = createIssue(handle, owner, { requestId: "r1", title: "只认最新 ask", issueType: "task" })
    appendBotTimeline(handle, service, askInput(issue.id, { at: 1_000, payload: { ...askPayload, question: "旧问题" } }))
    answerAsk(handle, owner, { requestId: "a-1", issueId: issue.id, askId: "ask-1", choices: ["thu"], at: 1_500 })
    appendBotTimeline(handle, service, askInput(issue.id, { requestId: "ask-2", at: 2_000, payload: { ...askPayload, question: "新问题" } }))
    const states = listBotStates(handle, owner.workspaceId)
    expect(states[0]?.ask?.question).toBe("新问题")
    const rows = handle.read(tx => tx.activity.list("issue", issue.id, 100))
    expect(rows.filter(row => row.event === "bots/ask")).toHaveLength(2)
    handle.close()
  })

  it("validates choices, single/multi count and free-text permission against the targeted ask", () => {
    const handle = db()
    const expectInvalid = (input: Parameters<typeof answerAsk>[2], field: string, reason: string): void => {
      expect(() => answerAsk(handle, owner, input)).toThrowError(
        expect.objectContaining({ code: "issue/invalid", details: expect.objectContaining({ field, reason }) }),
      )
    }
    const withAsk = (requestId: string, payload: Record<string, unknown> = askPayload): string => {
      const created = createIssue(handle, owner, { requestId, title: requestId, issueType: "task" })
      appendBotTimeline(handle, service, askInput(created.id, { payload }))
      return created.id
    }

    const singleId = withAsk("r-single", { ...askPayload, multi: false, askFreeText: true })
    expectInvalid({ requestId: "v1", issueId: singleId, askId: "ask-1", choices: ["not-an-option"] }, "choices", "unknown-option")
    expectInvalid({ requestId: "v2", issueId: singleId, askId: "ask-1", choices: ["thu", "fri"] }, "choices", "too-many")
    expect(() => answerAsk(handle, owner, { requestId: "v3", issueId: singleId, askId: "ask-1", text: "补充" })).not.toThrow()

    // Multi-select accepts several option keys but still rejects unknown keys.
    const multiId = withAsk("r-multi", { ...askPayload, multi: true })
    expectInvalid({ requestId: "m-1", issueId: multiId, askId: "ask-1", choices: ["thu", "sat"] }, "choices", "unknown-option")
    expect(() => answerAsk(handle, owner, { requestId: "m1", issueId: multiId, askId: "ask-1", choices: ["thu", "fri"] })).not.toThrow()

    // askFreeText: false rejects free text but accepts option choices.
    const noTextId = withAsk("r-notext", { ...askPayload, askFreeText: false })
    expectInvalid({ requestId: "n1", issueId: noTextId, askId: "ask-1", text: "写点什么" }, "text", "free-text-not-allowed")
    expect(() => answerAsk(handle, owner, { requestId: "n2", issueId: noTextId, askId: "ask-1", choices: ["thu"] })).not.toThrow()
    handle.close()
  })

  it("keeps the bot actor on listBotStates.actorId when answerAsk writes the working state", () => {
    const handle = db()
    const issue = createIssue(handle, owner, { requestId: "r1", title: "回答后 actor", issueType: "task" })
    appendBotTimeline(handle, service, stateInput(issue.id, { actorId: "dsh:bot-1", payload: { state: "needs_you", by: "vela", since: 1_000 } }))
    appendBotTimeline(handle, service, askInput(issue.id))
    answerAsk(handle, owner, { requestId: "ans-1", issueId: issue.id, askId: "ask-1", choices: ["thu"], at: 3_000 })

    const after = listBotStates(handle, owner.workspaceId)[0]
    expect(after).toMatchObject({ state: "working", since: 3_000, actorId: "dsh:bot-1" })
    const rows = handle.read(tx => tx.activity.list("issue", issue.id, 100))
    const answerState = rows.filter(row => row.event === "bots/state").at(-1)
    expect(answerState?.actorId).toBe("owner")
    expect(answerState?.payload).toMatchObject({ state: "working", reason: "answer" })

    // Without an earlier bot-written state the answer writer is the only actor available.
    const bare = createIssue(handle, owner, { requestId: "r2", title: "无先前状态", issueType: "task" })
    appendBotTimeline(handle, service, askInput(bare.id))
    answerAsk(handle, owner, { requestId: "ans-2", issueId: bare.id, askId: "ask-1", choices: ["thu"], at: 4_000 })
    expect(listBotStates(handle, owner.workspaceId).find(entry => entry.issueId === bare.id)).toMatchObject({
      state: "working",
      actorId: "owner",
    })
    handle.close()
  })

  it("keeps bots/wait out of listBotStates (activity stream only; waiting state uses bots/state)", () => {
    const handle = db()
    const issue = createIssue(handle, owner, { requestId: "r1", title: "只有 wait", issueType: "task" })
    appendBotTimeline(handle, service, {
      requestId: "w-1",
      issueId: issue.id,
      sourceKind: "dsh-bot-wait",
      sourceId: "wait-1",
      event: "bots/wait",
      payload: { waitingBy: "vela", waitingFor: "CI" },
    })
    expect(listBotStates(handle, owner.workspaceId)).toEqual([])
    appendBotTimeline(handle, service, stateInput(issue.id, { payload: { state: "waiting", by: "vela", since: 1_000 } }))
    expect(listBotStates(handle, owner.workspaceId)[0]).toMatchObject({ issueId: issue.id, state: "waiting", since: 1_000 })
    handle.close()
  })
})

describe("activity window beyond 10,000 rows", () => {
  it("still dedupes asks and answers them when the issue has more than 10,000 earlier activity rows", () => {
    const handle = db()
    const issue = createIssue(handle, owner, { requestId: "r1", title: "长工单", issueType: "task" })
    // Fill past both the old ascending window and the newest window.
    handle.transaction((tx) => {
      for (let index = 0; index < 10_050; index += 1) {
        tx.activity.append({
          entityKind: "issue",
          entityId: issue.id,
          event: "comment/created",
          actorId: "mem-1",
          at: 1_000 + index,
          uid: `comment:${String(index)}`,
          payload: { commentId: `c-${String(index)}` },
        })
      }
    })
    const written = appendBotTimeline(handle, service, askInput(issue.id, { at: 20_000 }))
    expect(written.duplicate).toBe(false)
    expect(written.row.uid).toBe(`bots:ask:${issue.id}:ask-1`)

    // Ask is inside the newest window, so listBotStates sees it and a replay is a duplicate.
    const states = listBotStates(handle, owner.workspaceId)
    expect(states[0]?.ask).toMatchObject({ askId: "ask-1", question: "周四还是周五发版？" })
    const replay = appendBotTimeline(handle, service, askInput(issue.id, { requestId: "ask-replay", at: 20_100 }))
    expect(replay.duplicate).toBe(true)
    expect(replay.row.seq).toBe(written.row.seq)

    // Answering succeeds, and a later ask with the same askId becomes a new occurrence.
    const answered = answerAsk(handle, owner, { requestId: "ans-1", issueId: issue.id, askId: "ask-1", choices: ["thu"], at: 21_000 })
    expect(answered.duplicate).toBe(false)
    expect(answered.replayed).toBe(false)
    expect(answered.row.uid).toBe(`bots:answer:${issue.id}:ask-1`)
    expect(answered.row.seq).toBeGreaterThan(written.row.seq)
    const secondAsk = appendBotTimeline(handle, service, askInput(issue.id, {
      requestId: "ask-2", at: 22_000, payload: { ...askPayload, question: "再问一次？" },
    }))
    expect(secondAsk.duplicate).toBe(false)
    expect(secondAsk.row.uid).toBe(`bots:ask:${issue.id}:ask-1:2`)
    const secondAnswer = answerAsk(handle, owner, { requestId: "ans-2", issueId: issue.id, askId: "ask-1", choices: ["fri"], at: 23_000 })
    expect(secondAnswer.duplicate).toBe(false)
    expect(secondAnswer.row.uid).toBe(`bots:answer:${issue.id}:ask-1:2`)
    handle.close()
  })

  it("does not collide on occurrence uids when an ask occurrence is older than the newest window", () => {
    const handle = db()
    const issue = createIssue(handle, owner, { requestId: "r1", title: "窗口外 occurrence", issueType: "task" })
    const firstAsk = appendBotTimeline(handle, service, askInput(issue.id, { at: 1_000 }))
    answerAsk(handle, owner, { requestId: "a-1", issueId: issue.id, askId: "ask-1", choices: ["thu"], at: 1_500 })
    // Push the first occurrence out of the newest 10,000-row window.
    handle.transaction((tx) => {
      for (let index = 0; index < 10_050; index += 1) {
        tx.activity.append({
          entityKind: "issue",
          entityId: issue.id,
          event: "comment/created",
          actorId: "mem-1",
          at: 2_000 + index,
          uid: `comment:${String(index)}`,
          payload: { commentId: `c-${String(index)}` },
        })
      }
    })
    const secondAsk = appendBotTimeline(handle, service, askInput(issue.id, {
      requestId: "ask-2", at: 20_000, payload: { ...askPayload, question: "窗口外再问？" },
    }))
    expect(secondAsk.duplicate).toBe(false)
    expect(secondAsk.row.uid).toBe(`bots:ask:${issue.id}:ask-1:2`)
    expect(secondAsk.row.seq).toBeGreaterThan(firstAsk.row.seq)
    const states = listBotStates(handle, owner.workspaceId)
    expect(states[0]?.ask?.question).toBe("窗口外再问？")
    const answer = answerAsk(handle, owner, { requestId: "a-2", issueId: issue.id, askId: "ask-1", choices: ["fri"], at: 21_000 })
    expect(answer.duplicate).toBe(false)
    expect(answer.row.uid).toBe(`bots:answer:${issue.id}:ask-1:2`)
    handle.close()
  })
})
