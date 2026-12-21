/**
 * Bridge between editor annotations and the host Conversation composer.
 *
 * The annotation UI lives in the generic editor subpath without host imports.
 * The Matter client plugin registers one session bridge here at apply time;
 * submitting an annotation inserts the quoted text through DSH's native
 * `SessionInput.insertQuote` channel and appends the annotation body to the
 * active Session's draft without sending it to the model. The bridge lives on
 * a `Symbol.for` global slot so every bundled copy of `@matter/ui-matter/editor`
 * shares it. The user reviews and sends the message from the Conversation input box.
 *
 * @module @matter/ui-matter/client/editor/annotation-session
 */

/** Content one annotation contributes to the Conversation composer. */
export interface AnnotationDraftInput {
  /** Localized noun for the annotation, shown on the native quote preview. */
  readonly label: string
  /** Optional host context such as the work-item id and title. */
  readonly context?: string
  /** Text the annotation is attached to. */
  readonly quote: string
  /** Annotation body appended to the draft text. */
  readonly comment: string
}

/** Outcome of adding one annotation to the Conversation composer. */
export type AnnotationSessionResult =
  | { readonly ok: true; readonly sessionId: string }
  | {
    readonly ok: false
    readonly reason: "unavailable" | "failed"
    readonly message?: string
  }

/** Host operations the annotation UI may call. */
export interface AnnotationSessionBridge {
  /** Put the annotation quote and comment into the active Conversation input without sending it. */
  enqueue(input: AnnotationDraftInput): Promise<AnnotationSessionResult>
  /** Reveal a Session in the main Conversation area. */
  open(sessionId: string): void
}

/** Structural copy of the host QuoteSummary used by the native quote node. */
interface QuoteSummaryLike {
  readonly label: string
  readonly title: string
  readonly detail?: string
  readonly body: string
}

/** Minimal SessionInput facade used by the annotation bridge. */
interface SessionInputLike {
  readonly state?: {
    getSnapshot(): {
      readonly draft?: string
      readonly phase?: string
    }
  }
  insertQuote?(text: string, summary?: QuoteSummaryLike): boolean
  focus?(): void
}

/** Minimal per-session input registry. */
interface ConversationInputLike {
  for?(scope: SessionScopeLike): SessionInputLike
  requestDraftInitialization?(binding: unknown, options: {
    readonly prompt?: string
    readonly whenDraftExists?: "replace" | "append" | "keep"
  }): "applied" | "preserved" | "blocked"
}

/** Minimal Conversation service surface used through a scoped context. */
interface ConversationLike {
  readonly input?: ConversationInputLike
}

/** Minimal Agent-scoped context surface. */
interface SessionScopeLike {
  get?(name: string): unknown
  readonly conversation?: unknown
}

/** Minimal Session reference from `sessions.retain`. */
interface SessionReferenceLike {
  readonly ready: Promise<unknown>
  readonly binding?: unknown
  release(): void
}

/** Minimal Session controller surface. */
interface SessionsLike {
  scope?(sessionId: string): SessionScopeLike | undefined
  binding?(sessionId: string): unknown
  retain?(sessionId: string, options: {
    readonly source: string
    readonly connection?: boolean
    readonly signal?: AbortSignal
  }): SessionReferenceLike
  readonly list?: {
    getSnapshot(): {
      readonly byId?: Readonly<Record<string, {
        readonly retainedBy?: { readonly mainView?: number }
      } | undefined>>
    }
  }
}

/** Minimal uiSession surface exposing the main Conversation binding. */
interface UiSessionLike {
  readonly adapter?: {
    readonly current?: {
      getSnapshot(): {
        readonly key?: string
        readonly props?: { readonly sessionId?: string }
      }
    }
  }
}

/** Minimal navigation surface used to reveal a Session. */
interface UiWorkspaceLike {
  openSession?(target: string): void
}

/** Host services the bridge reads. */
export interface MatterSessionContext {
  readonly sessions?: SessionsLike
  readonly uiSession?: UiSessionLike
  readonly uiWorkspace?: UiWorkspaceLike
  /** Optional service lookup for services attached after plugin apply. */
  get?(name: string): unknown
}

/** Read the Conversation service off a scoped context when present. */
function conversationOf(scope: SessionScopeLike | undefined): ConversationLike | undefined {
  if (scope === undefined) return undefined
  try {
    const fromGet = typeof scope.get === "function" ? scope.get("conversation") : undefined
    const candidate = fromGet ?? scope.conversation
    return typeof candidate === "object" && candidate !== null ? candidate as ConversationLike : undefined
  } catch {
    return undefined
  }
}

/** Resolve the Session currently shown in the main Conversation area. */
function currentSessionId(ctx: MatterSessionContext): string | undefined {
  try {
    const binding = ctx.uiSession?.adapter?.current?.getSnapshot()
    const fromUi = binding?.props?.sessionId ?? binding?.key
    if (typeof fromUi === "string" && fromUi !== "") return fromUi
  } catch {
    // The Session adapter may not be mounted in tests or embedded shells.
  }
  const byId = ctx.sessions?.list?.getSnapshot().byId
  if (byId !== undefined) {
    for (const [sessionId, summary] of Object.entries(byId)) {
      if ((summary?.retainedBy?.mainView ?? 0) > 0) return sessionId
    }
  }
  return undefined
}

/** Native clipboard form of one quote: every line prefixed with `> `. */
function quoteMarkdownOf(quote: string): string {
  return quote.replace(/\r\n?/gu, "\n").split("\n").map((line) => `> ${line}`).join("\n")
}

/** Whether every nonblank line of the comment already exists as a draft line. */
function commentInDraft(draft: string, comment: string): boolean {
  const lines = comment.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "")
  if (lines.length === 0) return true
  const existing = new Set(draft.split(/\r?\n/).map((line) => line.trim()))
  return lines.every((line) => existing.has(line))
}

/**
 * Put the annotation quote and comment into one Session's composer.
 *
 * The two native edits are not atomic, so a retry checks the current draft
 * before each step: a quote or comment already written by a partially failed
 * attempt is not inserted again.
 */
async function enqueueInInput(
  ctx: MatterSessionContext,
  sessionId: string,
  draft: AnnotationDraftInput,
): Promise<void> {
  const sessions = ctx.sessions
  if (sessions === undefined) throw new Error("sessions unavailable")
  let temporary: SessionReferenceLike | undefined
  try {
    if (sessions.scope?.(sessionId) === undefined || sessions.binding?.(sessionId) === undefined) {
      if (typeof sessions.retain !== "function") throw new Error("session scope unavailable")
      temporary = sessions.retain(sessionId, { source: "matter", connection: false })
      await temporary.ready
    }
    const scope = sessions.scope?.(sessionId)
    const binding = sessions.binding?.(sessionId) ?? temporary?.binding
    const conversation = conversationOf(scope)
    const inputModel = conversation?.input
    const facade = scope === undefined ? undefined : inputModel?.for?.(scope)
    if (scope === undefined || binding === undefined || inputModel === undefined || facade === undefined) {
      throw new Error("conversation input unavailable")
    }
    const state = facade.state?.getSnapshot?.()
    if (state?.phase !== undefined && state.phase !== "plain") {
      throw new Error("conversation input is busy")
    }
    const context = draft.context?.trim() ?? ""
    const summary: QuoteSummaryLike = {
      label: draft.label,
      title: context === "" ? draft.label : context,
      body: draft.quote,
    }
    const before = state?.draft ?? ""
    const quoteText = quoteMarkdownOf(draft.quote)
    const quotePresent = quoteText !== "" && before.includes(quoteText)
    if (!quotePresent && facade.insertQuote?.(draft.quote, summary) !== true) {
      throw new Error("conversation input rejected the quote")
    }
    const comment = draft.comment.trim()
    if (comment !== "" && !commentInDraft(before, comment)) {
      const initialized = inputModel.requestDraftInitialization?.(binding, {
        prompt: comment,
        whenDraftExists: "append",
      })
      if (initialized !== "applied") throw new Error("conversation input rejected the comment")
    }
    facade.focus?.()
  } finally {
    temporary?.release()
  }
}

/**
 * Create the host bridge that routes annotations to the active Conversation input.
 * @param ctx - Matter client context carrying the official Session services.
 * @returns bridge usable by the annotation UI.
 */
export function createMatterAnnotationSessionBridge(ctx: MatterSessionContext): AnnotationSessionBridge {
  return {
    async enqueue(input) {
      const sessionId = currentSessionId(ctx)
      if (sessionId === undefined) return { ok: false, reason: "unavailable" }
      try {
        await enqueueInInput(ctx, sessionId, input)
        return { ok: true, sessionId }
      } catch (error: unknown) {
        return {
          ok: false,
          reason: "failed",
          message: error instanceof Error ? error.message : String(error),
        }
      }
    },
    open(sessionId) {
      let workspace = ctx.uiWorkspace
      if (workspace === undefined) {
        try {
          const attached = typeof ctx.get === "function" ? ctx.get("uiWorkspace") : undefined
          if (typeof attached === "object" && attached !== null) workspace = attached as UiWorkspaceLike
        } catch {
          workspace = undefined
        }
      }
      workspace?.openSession?.(sessionId)
    },
  }
}

const BRIDGE_SYMBOL = Symbol.for("@matter/ui-matter/annotation-session-bridge")

/** Global slot keyed by a registry symbol so separately bundled editor copies share one bridge. */
type BridgeStore = { [key: symbol]: AnnotationSessionBridge | null | undefined }

/** Read the process-wide bridge slot. */
function bridgeStore(): BridgeStore {
  return globalThis as unknown as BridgeStore
}

/**
 * Install the active annotation session bridge for every bundled editor copy.
 * @param bridge - bridge to install, or null to clear.
 * @returns disposer that clears the bridge only when it is still the active one.
 */
export function setAnnotationSessionBridge(bridge: AnnotationSessionBridge | null): () => void {
  const store = bridgeStore()
  store[BRIDGE_SYMBOL] = bridge
  return () => {
    if (store[BRIDGE_SYMBOL] === bridge) store[BRIDGE_SYMBOL] = null
  }
}

/**
 * Read the currently installed annotation session bridge.
 * @returns the active bridge, or null outside the Matter client plugin.
 */
export function getAnnotationSessionBridge(): AnnotationSessionBridge | null {
  return bridgeStore()[BRIDGE_SYMBOL] ?? null
}
