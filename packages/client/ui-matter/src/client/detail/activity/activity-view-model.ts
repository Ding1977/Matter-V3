/**
 * Pure projection from normalized activity DTOs to display entries. Event
 * prose, icons and tones come from the existing activity-events table; other
 * kinds read only their documented payload fields. Unknown kinds and malformed
 * payloads yield undefined instead of throwing or leaking raw data.
 *
 * @module @matter/ui-matter/client/detail/activity/activity-view-model
 */

import type { IssueActivityItemDto } from "../../contract/index.ts"
import type { Translate } from "../../locale.ts"
import {
  activityActorOf,
  describeActivityEvent,
  type ActivityChangeView,
  type ActivityIconKey,
  type ActivityTone,
} from "../activity-events.ts"

/** Normalized activity kinds with built-in renderers. */
export type ActivityEntryKind =
  | "event" | "comment" | "ask" | "worker-start" | "worker-finish" | "wait"

/** Avatar family for an activity actor. */
export type ActivityAvatarKind = "member" | "owner" | "agent" | "bot" | "system" | "orca"

/** Display identity of an activity actor. */
export interface ActivityActorView {
  readonly label: string
  readonly avatarKind: ActivityAvatarKind
  /** Display name or type label for agent/bot actors. */
  readonly agent?: string
}

/** Comment-specific display fields parsed from `payloadJson`. */
export interface ActivityCommentView {
  readonly md: string
  readonly replyTo?: string
  readonly attachedFiles?: readonly string[]
  readonly waiting?: boolean
  readonly answered?: boolean
}

/** One question line inside an ask card. */
export interface ActivityAskStepView {
  readonly question: string
  readonly answer?: string
  readonly recommended?: boolean
  readonly multi?: boolean
}

/** Ask-specific display fields parsed from `payloadJson`. */
export interface ActivityAskView {
  readonly question: string
  readonly steps: readonly ActivityAskStepView[]
  readonly answeredCount: number
  readonly total: number
  readonly state: "open" | "answered" | "waiting"
}

/** Worker-specific display fields parsed from `payloadJson`. */
export interface ActivityWorkerView {
  readonly title: string
  readonly agent?: string
  readonly phase?: string
  readonly state?: "running" | "done" | "failed" | "stopped"
  readonly reason?: string
  readonly report?: string
}

/** Wait-specific display fields parsed from `payloadJson`. */
export interface ActivityWaitView {
  readonly waitingBy: string
  readonly waitingFor: string
  readonly since?: number
}

/** One displayable activity entry; cards consume only this shape. */
export interface ActivityViewEntry {
  readonly key: string
  readonly kind: ActivityEntryKind
  readonly itemId: string
  readonly actor: ActivityActorView
  /** Event cards: the whole actor-leading sentence; other kinds use actor.label as name. */
  readonly heading?: string
  readonly body?: string
  readonly changes?: readonly ActivityChangeView[]
  readonly at: number
  readonly tone?: ActivityTone
  readonly quiet?: boolean
  /** Needs you and similar tags. */
  readonly tag?: "needs-you"
  /** Whether the body folds behind a three-line toggle (only comments). */
  readonly clamp?: boolean
  /** Reserved for system/Orca events drawn as a muted rail line rather than a card. */
  readonly systemLine?: boolean
  /** Event metadata kept for `data-activity-*` anchors and glyph selection. */
  readonly eventType?: string
  readonly source?: string
  readonly iconKey?: ActivityIconKey
  readonly comment?: ActivityCommentView
  readonly ask?: ActivityAskView
  readonly worker?: ActivityWorkerView
  readonly wait?: ActivityWaitView
}

/** Inputs shared by every kind projection. */
export interface ActivityEntryContext {
  readonly t: Translate
  /** Newest loaded agent/bot comment id; that comment stays unclamped. */
  readonly latestBotCommentId?: string
}

type UnknownRecord = Readonly<Record<string, unknown>>

function recordOf(value: unknown): UnknownRecord | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as UnknownRecord : undefined
}

function stringOf(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined
}

function payloadOf(item: IssueActivityItemDto): UnknownRecord | undefined {
  if (item.payloadJson === undefined) return {}
  try {
    const parsed: unknown = JSON.parse(item.payloadJson)
    return recordOf(parsed)
  } catch {
    return undefined
  }
}

function actorViewOf(item: IssueActivityItemDto, t: Translate): ActivityActorView {
  if (item.actorId === "orca") {
    const label = item.actorName !== undefined && item.actorName.trim() !== "" ? item.actorName : t("activityActorOrca")
    return { label, avatarKind: "orca" }
  }
  const actor = activityActorOf(item, t)
  if (actor.agent) return { label: actor.label, avatarKind: "agent", agent: actor.label }
  if (actor.system) return { label: actor.label, avatarKind: "system" }
  if (item.actorId === "owner" && (item.actorName === undefined || item.actorName.trim() === "")) {
    return { label: actor.label, avatarKind: "owner" }
  }
  return { label: actor.label, avatarKind: "member" }
}

function eventEntry(item: IssueActivityItemDto, t: Translate): ActivityViewEntry {
  const description = describeActivityEvent(item, t)
  const actor = actorViewOf(item, t)
  const systemLine = actor.avatarKind === "orca"
  return {
    key: item.id,
    kind: "event",
    itemId: item.id,
    actor,
    heading: `${actor.label} ${description.summary}`,
    ...(description.detail === undefined ? {} : { body: description.detail }),
    ...(description.changes === undefined ? {} : { changes: description.changes }),
    at: item.at,
    tone: description.tone,
    quiet: systemLine,
    ...(systemLine ? { systemLine: true } : {}),
    eventType: item.eventType,
    source: item.source,
    iconKey: description.iconKey,
  }
}

function commentEntry(item: IssueActivityItemDto, context: ActivityEntryContext): ActivityViewEntry | undefined {
  const payload = payloadOf(item)
  if (payload === undefined) return undefined
  const md = stringOf(payload["md"])
  if (md === undefined) return undefined
  const commentId = stringOf(payload["commentId"]) ?? item.id
  const waiting = payload["waiting"] === true || payload["answered"] === false
  const answered = payload["answered"] === true
  const latestBot = context.latestBotCommentId !== undefined
    && (context.latestBotCommentId === commentId || context.latestBotCommentId === item.id)
  const replyTo = stringOf(payload["replyTo"])
  const files = Array.isArray(payload["attachedFiles"])
    ? payload["attachedFiles"].filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "")
    : []
  const actor = actorViewOf(item, context.t)
  return {
    key: item.id,
    kind: "comment",
    itemId: item.id,
    actor,
    body: md,
    at: item.at,
    quiet: answered,
    ...(waiting ? { tag: "needs-you" as const } : {}),
    clamp: !waiting && !latestBot,
    comment: {
      md,
      ...(replyTo === undefined ? {} : { replyTo }),
      ...(files.length === 0 ? {} : { attachedFiles: files }),
      waiting,
      answered,
    },
  }
}

function askStepsOf(value: unknown): readonly ActivityAskStepView[] {
  if (!Array.isArray(value)) return []
  const steps: ActivityAskStepView[] = []
  for (const entry of value) {
    const text = stringOf(entry)
    if (text !== undefined) {
      steps.push({ question: text })
      continue
    }
    const record = recordOf(entry)
    if (record === undefined) continue
    const question = stringOf(record["question"])
    if (question === undefined) continue
    const answer = stringOf(record["answer"])
    steps.push({
      question,
      ...(answer === undefined ? {} : { answer }),
      ...(record["recommended"] === true ? { recommended: true } : {}),
      ...(record["multi"] === true ? { multi: true } : {}),
    })
  }
  return steps
}

function askEntry(item: IssueActivityItemDto, t: Translate): ActivityViewEntry | undefined {
  const payload = payloadOf(item)
  if (payload === undefined) return undefined
  const steps = askStepsOf(payload["steps"])
  const question = stringOf(payload["question"]) ?? steps[0]?.question
  if (question === undefined) return undefined
  const answeredFromSteps = steps.filter(step => step.answer !== undefined).length
  const total = Math.max(
    typeof payload["total"] === "number" && Number.isFinite(payload["total"]) ? payload["total"] : steps.length,
    steps.length,
  )
  const answeredCount = Math.max(
    typeof payload["answeredCount"] === "number" && Number.isFinite(payload["answeredCount"])
      ? payload["answeredCount"]
      : answeredFromSteps,
    answeredFromSteps,
  )
  const stateRaw = stringOf(payload["state"])
  const answered = stateRaw === "answered" || (total > 0 && answeredCount >= total)
  const state: ActivityAskView["state"] = answered ? "answered" : stateRaw === "waiting" ? "waiting" : "open"
  const actor = actorViewOf(item, t)
  return {
    key: item.id,
    kind: "ask",
    itemId: item.id,
    actor,
    body: question,
    at: item.at,
    quiet: answered,
    ...(answered ? {} : { tag: "needs-you" as const }),
    clamp: false,
    ask: { question, steps, answeredCount, total, state },
  }
}

function workerEntry(item: IssueActivityItemDto, t: Translate, kind: "worker-start" | "worker-finish"): ActivityViewEntry | undefined {
  const payload = payloadOf(item)
  if (payload === undefined) return undefined
  const title = stringOf(payload["workerTitle"]) ?? stringOf(payload["title"])
  if (title === undefined) return undefined
  const agent = stringOf(payload["agent"])
  const phase = stringOf(payload["phase"])
  const stateRaw = stringOf(payload["state"])
  const state = stateRaw === "running" || stateRaw === "done" || stateRaw === "failed" || stateRaw === "stopped"
    ? stateRaw
    : undefined
  const reason = stringOf(payload["reason"])
  const report = stringOf(payload["report"])
  const actor = actorViewOf(item, t)
  return {
    key: item.id,
    kind,
    itemId: item.id,
    actor,
    at: item.at,
    ...(kind === "worker-finish" ? { quiet: true } : {}),
    worker: {
      title,
      ...(agent === undefined ? {} : { agent }),
      ...(phase === undefined ? {} : { phase }),
      ...(state === undefined ? {} : { state }),
      ...(reason === undefined ? {} : { reason }),
      ...(report === undefined ? {} : { report }),
    },
  }
}

function waitEntry(item: IssueActivityItemDto, t: Translate): ActivityViewEntry | undefined {
  const payload = payloadOf(item)
  if (payload === undefined) return undefined
  const waitingFor = stringOf(payload["waitingFor"])
  if (waitingFor === undefined) return undefined
  const actor = actorViewOf(item, t)
  const waitingBy = stringOf(payload["waitingBy"]) ?? actor.label
  const since = typeof payload["since"] === "number" && Number.isFinite(payload["since"]) ? payload["since"] : undefined
  return {
    key: item.id,
    kind: "wait",
    itemId: item.id,
    actor,
    body: waitingFor,
    at: item.at,
    ...(payload["tag"] === "needs-you" ? { tag: "needs-you" as const } : {}),
    clamp: false,
    wait: {
      waitingBy,
      waitingFor,
      ...(since === undefined ? {} : { since }),
    },
  }
}

/**
 * Project one activity DTO through the built-in kind mapping.
 * @param item - normalized activity item.
 * @param context - dictionary lookup and latest-bot-comment context.
 * @returns display entry, or undefined for unknown kinds or malformed payloads.
 */
export function activityEntryOf(
  item: IssueActivityItemDto,
  context: ActivityEntryContext,
): ActivityViewEntry | undefined {
  if (item.kind === "event") return eventEntry(item, context.t)
  if (item.kind === "comment") return commentEntry(item, context)
  if (item.kind === "ask") return askEntry(item, context.t)
  if (item.kind === "worker-start" || item.kind === "worker-finish") return workerEntry(item, context.t, item.kind)
  if (item.kind === "wait") return waitEntry(item, context.t)
  return undefined
}
