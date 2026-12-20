import { describe, expect, it, vi } from "vitest"
import {
  createMatterAnnotationSessionBridge,
  getAnnotationSessionBridge,
  setAnnotationSessionBridge,
} from "../src/client/editor/annotation-session.ts"

/** Build a fake scoped conversation exposing the native input facade. */
function createConversation(overrides: {
  readonly insertQuote?: ReturnType<typeof vi.fn>
  readonly requestDraftInitialization?: ReturnType<typeof vi.fn>
  readonly state?: () => { readonly draft?: string; readonly phase?: string }
} = {}) {
  const insertQuote = overrides.insertQuote ?? vi.fn(() => true)
  const requestDraftInitialization = overrides.requestDraftInitialization ?? vi.fn(() => "applied")
  const focus = vi.fn()
  const send = vi.fn()
  const state = { getSnapshot: overrides.state ?? (() => ({ draft: "", phase: "plain" })) }
  const scope = {
    get: (name: string) => (name === "conversation"
      ? {
        send,
        input: {
          for: () => ({ insertQuote, focus, state }),
          requestDraftInitialization,
        },
      }
      : undefined),
  }
  return { scope, insertQuote, requestDraftInitialization, focus, send }
}

describe("createMatterAnnotationSessionBridge", () => {
  it("inserts the annotation quote and comment into the active conversation input without sending", async () => {
    const conversation = createConversation()
    const binding = { sessionId: "session-main" }
    const openSession = vi.fn()
    const bridge = createMatterAnnotationSessionBridge({
      uiSession: {
        adapter: { current: { getSnapshot: () => ({ props: { sessionId: "session-main" } }) } },
      },
      sessions: {
        scope: (sessionId) => (sessionId === "session-main" ? conversation.scope : undefined),
        binding: (sessionId) => (sessionId === "session-main" ? binding : undefined),
      },
      uiWorkspace: { openSession },
    })

    const result = await bridge.enqueue({
      label: "批注",
      context: "ISS-3 示例工单",
      quote: "背景",
      comment: "需要确认范围",
    })

    expect(result).toEqual({ ok: true, sessionId: "session-main" })
    expect(conversation.insertQuote).toHaveBeenCalledWith("背景", {
      label: "批注",
      title: "ISS-3 示例工单",
      body: "背景",
    })
    expect(conversation.requestDraftInitialization).toHaveBeenCalledWith(binding, {
      prompt: "需要确认范围",
      whenDraftExists: "append",
    })
    expect(conversation.insertQuote.mock.invocationCallOrder[0])
      .toBeLessThan(conversation.requestDraftInitialization.mock.invocationCallOrder[0] ?? 0)
    expect(conversation.focus).toHaveBeenCalledTimes(1)
    expect(conversation.send).not.toHaveBeenCalled()
    bridge.open("session-main")
    expect(openSession).toHaveBeenCalledWith("session-main")
  })

  it("uses the annotation label as the quote title when no host context is given", async () => {
    const conversation = createConversation()
    const bridge = createMatterAnnotationSessionBridge({
      uiSession: { adapter: { current: { getSnapshot: () => ({ props: { sessionId: "session-main" } }) } } },
      sessions: {
        scope: () => conversation.scope,
        binding: () => ({ sessionId: "session-main" }),
      },
    })

    await expect(bridge.enqueue({ label: "Annotation", quote: "背景", comment: "Check scope" }))
      .resolves.toEqual({ ok: true, sessionId: "session-main" })
    expect(conversation.insertQuote).toHaveBeenCalledWith("背景", {
      label: "Annotation",
      title: "Annotation",
      body: "背景",
    })
  })

  it("falls back to the main-view retained session when the UI adapter is absent", async () => {
    const conversation = createConversation()
    const bridge = createMatterAnnotationSessionBridge({
      sessions: {
        list: {
          getSnapshot: () => ({
            byId: {
              other: { retainedBy: { mainView: 0 } },
              current: { retainedBy: { mainView: 1 } },
            },
          }),
        },
        scope: () => conversation.scope,
        binding: () => ({ sessionId: "current" }),
      },
    })

    await expect(bridge.enqueue({ label: "批注", quote: "背景", comment: "需要确认" }))
      .resolves.toEqual({ ok: true, sessionId: "current" })
    expect(conversation.insertQuote).toHaveBeenCalledTimes(1)
  })

  it("retains the session while touching its input when no scope is mounted yet", async () => {
    const conversation = createConversation()
    const binding = { sessionId: "session-1" }
    const release = vi.fn()
    let retained = false
    const bridge = createMatterAnnotationSessionBridge({
      uiSession: { adapter: { current: { getSnapshot: () => ({ props: { sessionId: "session-1" } }) } } },
      sessions: {
        scope: () => (retained ? conversation.scope : undefined),
        binding: () => (retained ? binding : undefined),
        retain: (_sessionId, options) => {
          expect(options.source).toBe("matter")
          retained = true
          return { ready: Promise.resolve({}), binding, release }
        },
      },
    })

    await expect(bridge.enqueue({ label: "批注", quote: "背景", comment: "需要确认" }))
      .resolves.toEqual({ ok: true, sessionId: "session-1" })
    expect(conversation.focus).toHaveBeenCalledTimes(1)
    expect(release).toHaveBeenCalledTimes(1)
  })

  it("reports an unavailable conversation when no session window is open", async () => {
    const bridge = createMatterAnnotationSessionBridge({})
    await expect(bridge.enqueue({ label: "批注", quote: "背景", comment: "需要确认" }))
      .resolves.toEqual({ ok: false, reason: "unavailable" })
  })

  it("reports a failure when the composer rejects the native quote", async () => {
    const conversation = createConversation({ insertQuote: vi.fn(() => false) })
    const bridge = createMatterAnnotationSessionBridge({
      uiSession: { adapter: { current: { getSnapshot: () => ({ props: { sessionId: "session-main" } }) } } },
      sessions: {
        scope: () => conversation.scope,
        binding: () => ({ sessionId: "session-main" }),
      },
    })

    await expect(bridge.enqueue({ label: "批注", quote: "背景", comment: "需要确认" }))
      .resolves.toEqual({ ok: false, reason: "failed", message: "conversation input rejected the quote" })
    expect(conversation.requestDraftInitialization).not.toHaveBeenCalled()
  })

  it("refuses to touch the draft while the composer is busy", async () => {
    const conversation = createConversation({ state: () => ({ draft: "", phase: "sending" }) })
    const bridge = createMatterAnnotationSessionBridge({
      uiSession: { adapter: { current: { getSnapshot: () => ({ props: { sessionId: "session-main" } }) } } },
      sessions: {
        scope: () => conversation.scope,
        binding: () => ({ sessionId: "session-main" }),
      },
    })

    await expect(bridge.enqueue({ label: "批注", quote: "背景", comment: "需要确认" }))
      .resolves.toEqual({ ok: false, reason: "failed", message: "conversation input is busy" })
    expect(conversation.insertQuote).not.toHaveBeenCalled()
    expect(conversation.requestDraftInitialization).not.toHaveBeenCalled()
    expect(conversation.focus).not.toHaveBeenCalled()
  })

  it("does not repeat a quote or comment when retrying after a partial failure", async () => {
    let draft = ""
    let attempts = 0
    const insertQuote = vi.fn(() => {
      draft = "> 背景 "
      return true
    })
    const requestDraftInitialization = vi.fn(() => {
      attempts += 1
      if (attempts === 1) return "blocked"
      draft = `${draft.trimEnd()}\n需要确认`
      return "applied"
    })
    const conversation = createConversation({
      insertQuote,
      requestDraftInitialization,
      state: () => ({ draft, phase: "plain" }),
    })
    const bridge = createMatterAnnotationSessionBridge({
      uiSession: { adapter: { current: { getSnapshot: () => ({ props: { sessionId: "session-main" } }) } } },
      sessions: {
        scope: () => conversation.scope,
        binding: () => ({ sessionId: "session-main" }),
      },
    })
    const input = { label: "批注", quote: "背景", comment: "需要确认" }

    await expect(bridge.enqueue(input)).resolves.toEqual({
      ok: false,
      reason: "failed",
      message: "conversation input rejected the comment",
    })
    expect(insertQuote).toHaveBeenCalledTimes(1)

    await expect(bridge.enqueue(input)).resolves.toEqual({ ok: true, sessionId: "session-main" })
    expect(insertQuote).toHaveBeenCalledTimes(1)
    expect(requestDraftInitialization).toHaveBeenCalledTimes(2)
  })

  it("shares the installed bridge through a global symbol so separately bundled editors see it", () => {
    const bridge = { enqueue: vi.fn(), open: vi.fn() }
    const dispose = setAnnotationSessionBridge(bridge)
    const key = Symbol.for("@matter/ui-matter/annotation-session-bridge")
    expect((globalThis as Record<symbol, unknown>)[key]).toBe(bridge)
    expect(getAnnotationSessionBridge()).toBe(bridge)
    dispose()
    expect((globalThis as Record<symbol, unknown>)[key]).toBeNull()
    expect(getAnnotationSessionBridge()).toBeNull()
  })
})
