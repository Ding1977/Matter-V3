/**
 * Agent Channel domain: durable peer messaging with optional leased handoffs.
 *
 * Messages are the content truth. A handoff only tracks reliable delivery of a
 * request message; it never copies title, brief or result bodies. All writes are
 * synchronous transactions over Matter storage ports.
 *
 * @module @matter/agent-channel
 */

import { randomBytes } from "node:crypto"
import { decide } from "@matter/authorize"
import { createIssue } from "@matter/issue"
import type {
  AgentChannelRecord,
  ChannelApprovalRecord,
  ChannelApprovalStatus,
  ChannelCursorRecord,
  ChannelHandoffRecord,
  ChannelMessageRecord,
  ChannelParticipantRecord,
  ChannelParticipantRole,
  ChannelUsageRecord,
  ChannelWorkerRecord,
  ChannelWebhookAlertKind,
  ChannelWebhookAlertRecord,
  ChannelWebhookDeliveryRecord,
  ChannelWebhookPurpose,
  ChannelWebhookRecord,
  IssueRecord,
  MatterDb,
  MatterTransaction,
} from "@matter/storage"
import type { IssuePriority, IssueType, MemberRole } from "@matter/vocab"
import { WEBHOOK_ALERT_HISTORY_LIMIT, WEBHOOK_PROBE_JITTER_PERCENT, WEBHOOK_PROBE_MAX_INTERVAL_MS } from "./webhook-probe-policy.ts"
import { isLoopbackWebhookHost, isWebhookHostnameAllowed, normalizeWebhookAllowedHosts } from "./webhook-target.ts"

/** Stable error codes callers can route without parsing prose. */
export type ChannelErrorCode =
  | "channel/not-found"
  | "channel/forbidden"
  | "channel/archived"
  | "channel/paused"
  | "channel/rate-limited"
  | "channel/depth-exceeded"
  | "channel/budget-exhausted"
  | "channel/usage-required"
  | "webhook/not-found"
  | "webhook/invalid-state"
  | "approval/not-found"
  | "approval/invalid-state"
  | "approval/expired"
  | "webhook/replay-throttled"
  | "webhook/unauthorized"
  | "channel/invalid-request"
  | "channel/conflict"
  | "channel/lease-invalid"
  | "handoff/not-found"
  | "handoff/invalid-state"

/** Minimum domain-time gap between owner-authorized replays of the same dead webhook delivery. */
export const WEBHOOK_REPLAY_COOLDOWN_MS = 60_000
/** Maximum lifetime manual replays per delivery; normal dispatcher retry attempts do not consume this budget. */
export const WEBHOOK_MAX_REPLAYS = 3
/** Hard upper bound for one interactive runtime permission request; human decision must arrive before expiry. */
export const RUNTIME_PERMISSION_TTL_MS = 120_000

/** Domain failure. */
export class ChannelError extends Error {
  readonly code: ChannelErrorCode
  constructor(code: ChannelErrorCode, message: string) {
    super(message)
    this.name = "ChannelError"
    this.code = code
  }
}

/** Authenticated workspace member acting through a domain service. */
export interface ChannelMember {
  readonly memberId: string
  readonly role: MemberRole
}

/** Presence window for an Agent Channel worker heartbeat. */
export const CHANNEL_WORKER_ONLINE_TTL_MS = 60_000

/** One channel worker participant with its latest presence heartbeat. */
export interface ChannelWorkerView {
  readonly memberId: string
  readonly name?: string
  readonly kind?: string
  readonly workerId?: string
  readonly runtime?: string
  readonly registered: boolean
  readonly online: boolean
  readonly lastHeartbeatAt?: number
}

/** One named sliding-window quota; every configured rule is enforced independently. */
export interface ChannelRequestWindowRule {
  /** Stable non-empty label used in refusals and governance; unique within a channel (case-insensitive). */
  readonly name: string
  /** Positive maximum number of new handoffs (including manual retries) in the window. */
  readonly maxRequests: number
  /** Positive sliding window length in milliseconds. */
  readonly windowMs: number
}

/** Maximum number of named request-window rules stored in one policy. */
export const MAX_REQUEST_WINDOW_RULES = 16

/** Per-channel execution policy; persisted as JSON on the channel row. */
export interface ChannelPolicy {
  readonly leaseMs: number
  readonly maxAttempts: number
  readonly retryBaseMs: number
  readonly retryCapMs: number
  /** Optional channel-wide cap on newly created handoffs (including manual retries) per sliding window. */
  readonly maxRequestsPerWindow?: number
  /** Sliding window in milliseconds; required and positive when maxRequestsPerWindow is configured. */
  readonly requestWindowMs?: number
  /** Optional named multi-rule/multi-window quotas; all rules (and the legacy pair when set) are enforced together. */
  readonly requestWindows?: readonly ChannelRequestWindowRule[]
  /** Maximum causal request depth per root chain; root requests are depth 1. */
  readonly maxRequestDepth?: number
  /** Maximum cumulative explicitly reported token units per root chain; unknown values are not inferred. */
  readonly maxTokensPerChain?: number
  /** Maximum cumulative explicitly reported tool invocations per root chain. */
  readonly maxToolCallsPerChain?: number
  /** Maximum cumulative explicitly reported provider cost in integer micro-USD per root chain. */
  readonly maxCostMicrosPerChain?: number
  /** Consecutive terminal dead deliveries that auto-disable the webhook subscription; defaults to 1 (fail-closed on first dead letter). */
  readonly webhookFailureThreshold?: number
  /** Non-negative cooldown in domain milliseconds between owner-authorized replays of one dead delivery; defaults to WEBHOOK_REPLAY_COOLDOWN_MS. */
  readonly webhookReplayCooldownMs?: number
  /** Non-negative lifetime cap on owner-authorized replays of one delivery; defaults to WEBHOOK_MAX_REPLAYS. */
  readonly webhookMaxReplays?: number
  /** Automatic recovery probe base interval for an auto-disabled webhook in milliseconds; 0 (default) disables probing. */
  readonly webhookProbeIntervalMs?: number
  /** Optional positive exponential backoff cap for failed probes; must be >= webhookProbeIntervalMs when provided. Defaults to max(base, WEBHOOK_PROBE_MAX_INTERVAL_MS). */
  readonly webhookProbeMaxIntervalMs?: number
  /** Symmetric jitter percentage (integer 0..100) around nominal exponential probe delay; defaults to WEBHOOK_PROBE_JITTER_PERCENT. Clamped only at the inclusive [0, cap] bounds. */
  readonly webhookProbeJitterPercent?: number
}

/** Explicit usage metrics reported for one execution attempt. Omitted metrics stay unknown, never assumed zero. */
export interface ChannelUsageInput {
  readonly tokenUnits?: number
  readonly toolCalls?: number
  /** Provider-reported monetary cost in integer micro-USD (1 USD = 1,000,000). */
  readonly costMicros?: number
  readonly source?: string
}

export const DEFAULT_CHANNEL_POLICY: ChannelPolicy = {
  leaseMs: 600_000,
  maxAttempts: 3,
  retryBaseMs: 30_000,
  retryCapMs: 3_600_000,
  webhookFailureThreshold: 1,
  webhookReplayCooldownMs: WEBHOOK_REPLAY_COOLDOWN_MS,
  webhookMaxReplays: WEBHOOK_MAX_REPLAYS,
  webhookProbeIntervalMs: 0,
  webhookProbeJitterPercent: WEBHOOK_PROBE_JITTER_PERCENT,
}

const MAX_BODY = 65_536
const MAX_ERROR_CODE = 200
const MAX_HANDOFF_ATTEMPTS = 20
const MAX_OUTBOX_PAYLOAD_BYTES = 16 * 1024

function requireAction(actor: ChannelMember, action: "channel.read" | "channel.post" | "channel.manage"): void {
  const decision = decide({ role: actor.role, action })
  if (!decision.allowed) throw new ChannelError("channel/forbidden", `role ${actor.role} may not ${action}`)
}

function policyOf(channel: AgentChannelRecord): ChannelPolicy {
  try {
    const raw = JSON.parse(channel.policyJson) as Record<string, unknown>
    const value = (key: keyof ChannelPolicy, fallback: number): number => (
      typeof raw[key] === "number" && Number.isFinite(raw[key]) && (raw[key] as number) > 0
        ? Math.floor(raw[key] as number)
        : fallback
    )
    const optional = (key: "maxRequestsPerWindow" | "requestWindowMs" | "maxRequestDepth" | "maxTokensPerChain" | "maxToolCallsPerChain" | "maxCostMicrosPerChain" | "webhookFailureThreshold" | "webhookProbeMaxIntervalMs"): number | undefined => {
      const candidate = raw[key]
      return typeof candidate === "number" && Number.isSafeInteger(candidate) && candidate > 0 ? candidate : undefined
    }
    const nonNegative = (key: "webhookReplayCooldownMs" | "webhookMaxReplays" | "webhookProbeIntervalMs"): number | undefined => {
      const candidate = raw[key]
      return typeof candidate === "number" && Number.isSafeInteger(candidate) && candidate >= 0 ? candidate : undefined
    }
    const jitterPercent = ((): number | undefined => {
      const candidate = raw["webhookProbeJitterPercent"]
      return typeof candidate === "number" && Number.isSafeInteger(candidate) && candidate >= 0 && candidate <= 100 ? candidate : undefined
    })()
    const maxRequestsPerWindow = optional("maxRequestsPerWindow")
    const requestWindowMs = optional("requestWindowMs")
    const throttle = maxRequestsPerWindow !== undefined && requestWindowMs !== undefined ? { maxRequestsPerWindow, requestWindowMs } : {}
    let requestWindows: readonly ChannelRequestWindowRule[] = []
    try { requestWindows = parseRequestWindowRules(raw["requestWindows"]) } catch { requestWindows = [] }
    const maxRequestDepth = optional("maxRequestDepth")
    const maxTokensPerChain = optional("maxTokensPerChain")
    const maxToolCallsPerChain = optional("maxToolCallsPerChain")
    const maxCostMicrosPerChain = optional("maxCostMicrosPerChain")
    const webhookFailureThreshold = optional("webhookFailureThreshold")
    return {
      leaseMs: value("leaseMs", DEFAULT_CHANNEL_POLICY.leaseMs),
      // Legacy persisted policies could exceed the supported range; clamp on read so they stay usable.
      maxAttempts: Math.min(MAX_HANDOFF_ATTEMPTS, value("maxAttempts", DEFAULT_CHANNEL_POLICY.maxAttempts)),
      retryBaseMs: value("retryBaseMs", DEFAULT_CHANNEL_POLICY.retryBaseMs),
      retryCapMs: value("retryCapMs", DEFAULT_CHANNEL_POLICY.retryCapMs),
      ...throttle,
      ...(requestWindows.length === 0 ? {} : { requestWindows }),
      ...(maxRequestDepth === undefined ? {} : { maxRequestDepth }),
      ...(maxTokensPerChain === undefined ? {} : { maxTokensPerChain }),
      ...(maxToolCallsPerChain === undefined ? {} : { maxToolCallsPerChain }),
      ...(maxCostMicrosPerChain === undefined ? {} : { maxCostMicrosPerChain }),
      webhookFailureThreshold: webhookFailureThreshold ?? DEFAULT_CHANNEL_POLICY.webhookFailureThreshold ?? 1,
      webhookReplayCooldownMs: nonNegative("webhookReplayCooldownMs") ?? DEFAULT_CHANNEL_POLICY.webhookReplayCooldownMs ?? WEBHOOK_REPLAY_COOLDOWN_MS,
      webhookMaxReplays: nonNegative("webhookMaxReplays") ?? DEFAULT_CHANNEL_POLICY.webhookMaxReplays ?? WEBHOOK_MAX_REPLAYS,
      webhookProbeIntervalMs: nonNegative("webhookProbeIntervalMs") ?? 0,
      ...(optional("webhookProbeMaxIntervalMs") === undefined ? {} : { webhookProbeMaxIntervalMs: optional("webhookProbeMaxIntervalMs") }),
      webhookProbeJitterPercent: jitterPercent ?? DEFAULT_CHANNEL_POLICY.webhookProbeJitterPercent ?? WEBHOOK_PROBE_JITTER_PERCENT,
    }
  } catch {
    return DEFAULT_CHANNEL_POLICY
  }
}

function requireBody(value: string, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) throw new ChannelError("channel/invalid-request", `${label} must be non-empty`)
  if (Buffer.byteLength(value, "utf8") > MAX_BODY) throw new ChannelError("channel/invalid-request", `${label} exceeds ${String(MAX_BODY)} bytes`)
  return value
}

function requireRequestId(value: string): string {
  if (typeof value !== "string" || value.trim().length === 0) throw new ChannelError("channel/invalid-request", "requestId must be non-empty")
  return value
}

function parseRequestWindowRules(input: unknown): readonly ChannelRequestWindowRule[] {
  if (input === undefined || input === null) return []
  if (!Array.isArray(input)) throw new ChannelError("channel/invalid-request", "policy.requestWindows must be an array of request-window rules")
  if (input.length > MAX_REQUEST_WINDOW_RULES) throw new ChannelError("channel/invalid-request", `policy.requestWindows supports at most ${String(MAX_REQUEST_WINDOW_RULES)} rules`)
  const names = new Set<string>()
  const rules: ChannelRequestWindowRule[] = []
  for (const [index, candidate] of input.entries()) {
    if (candidate === null || typeof candidate !== "object" || Array.isArray(candidate)) throw new ChannelError("channel/invalid-request", `policy.requestWindows[${String(index)}] must be an object`)
    const raw = candidate as Record<string, unknown>
    const rawName = raw["name"]
    if (typeof rawName !== "string") throw new ChannelError("channel/invalid-request", `policy.requestWindows[${String(index)}].name must be a non-empty string`)
    const name = rawName.trim()
    if (name.length === 0 || name.length > 64 || /[\u0000-\u001f\u007f]/.test(name)) throw new ChannelError("channel/invalid-request", `policy.requestWindows[${String(index)}].name must be 1-64 printable characters`)
    const key = name.toLowerCase()
    if (names.has(key)) throw new ChannelError("channel/invalid-request", `policy.requestWindows has duplicate rule name ${JSON.stringify(name)}`)
    names.add(key)
    const maxRequests = raw["maxRequests"]
    const windowMs = raw["windowMs"]
    if (!Number.isSafeInteger(maxRequests) || (maxRequests as number) <= 0) throw new ChannelError("channel/invalid-request", `policy.requestWindows[${String(index)}].maxRequests must be a positive integer`)
    if (!Number.isSafeInteger(windowMs) || (windowMs as number) <= 0) throw new ChannelError("channel/invalid-request", `policy.requestWindows[${String(index)}].windowMs must be a positive integer`)
    rules.push({ name, maxRequests: maxRequests as number, windowMs: windowMs as number })
  }
  return rules
}

function parsePolicy(input: Partial<ChannelPolicy> | undefined): ChannelPolicy {
  const merged = { ...DEFAULT_CHANNEL_POLICY, ...(input ?? {}) }
  for (const key of ["leaseMs", "maxAttempts", "retryBaseMs", "retryCapMs"] as const) {
    if (!Number.isSafeInteger(merged[key]) || merged[key] <= 0) {
      throw new ChannelError("channel/invalid-request", `policy.${key} must be a positive integer`)
    }
  }
  if (merged.maxAttempts > MAX_HANDOFF_ATTEMPTS) {
    throw new ChannelError("channel/invalid-request", `policy.maxAttempts must be an integer from 1 to ${String(MAX_HANDOFF_ATTEMPTS)}`)
  }
  for (const key of ["maxRequestsPerWindow", "requestWindowMs", "maxRequestDepth", "maxTokensPerChain", "maxToolCallsPerChain", "maxCostMicrosPerChain", "webhookFailureThreshold", "webhookProbeMaxIntervalMs"] as const) {
    const value = merged[key]
    if (value !== undefined && (!Number.isSafeInteger(value) || value <= 0)) {
      throw new ChannelError("channel/invalid-request", `policy.${key} must be a positive integer when provided`)
    }
  }
  for (const key of ["webhookReplayCooldownMs", "webhookMaxReplays", "webhookProbeIntervalMs", "webhookProbeJitterPercent"] as const) {
    const value = merged[key]
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) {
      throw new ChannelError("channel/invalid-request", `policy.${key} must be a non-negative integer when provided`)
    }
  }
  if (merged.webhookProbeJitterPercent !== undefined && merged.webhookProbeJitterPercent > 100) {
    throw new ChannelError("channel/invalid-request", "policy.webhookProbeJitterPercent must be between 0 and 100")
  }
  if (merged.webhookProbeMaxIntervalMs !== undefined && merged.webhookProbeIntervalMs !== undefined && merged.webhookProbeIntervalMs > 0 && merged.webhookProbeMaxIntervalMs < merged.webhookProbeIntervalMs) {
    throw new ChannelError("channel/invalid-request", "policy.webhookProbeMaxIntervalMs must be >= policy.webhookProbeIntervalMs")
  }
  if ((merged.maxRequestsPerWindow === undefined) !== (merged.requestWindowMs === undefined)) {
    throw new ChannelError("channel/invalid-request", "policy.maxRequestsPerWindow and policy.requestWindowMs must be provided together")
  }
  const requestWindows = parseRequestWindowRules(merged.requestWindows)
  return {
    leaseMs: merged.leaseMs,
    maxAttempts: merged.maxAttempts,
    retryBaseMs: merged.retryBaseMs,
    retryCapMs: merged.retryCapMs,
    ...(merged.maxRequestsPerWindow === undefined ? {} : { maxRequestsPerWindow: merged.maxRequestsPerWindow }),
    ...(merged.requestWindowMs === undefined ? {} : { requestWindowMs: merged.requestWindowMs }),
    ...(requestWindows.length === 0 ? {} : { requestWindows }),
    ...(merged.maxRequestDepth === undefined ? {} : { maxRequestDepth: merged.maxRequestDepth }),
    ...(merged.maxTokensPerChain === undefined ? {} : { maxTokensPerChain: merged.maxTokensPerChain }),
    ...(merged.maxToolCallsPerChain === undefined ? {} : { maxToolCallsPerChain: merged.maxToolCallsPerChain }),
    ...(merged.maxCostMicrosPerChain === undefined ? {} : { maxCostMicrosPerChain: merged.maxCostMicrosPerChain }),
    webhookFailureThreshold: merged.webhookFailureThreshold ?? DEFAULT_CHANNEL_POLICY.webhookFailureThreshold ?? 1,
    webhookReplayCooldownMs: merged.webhookReplayCooldownMs ?? DEFAULT_CHANNEL_POLICY.webhookReplayCooldownMs ?? WEBHOOK_REPLAY_COOLDOWN_MS,
    webhookMaxReplays: merged.webhookMaxReplays ?? DEFAULT_CHANNEL_POLICY.webhookMaxReplays ?? WEBHOOK_MAX_REPLAYS,
    webhookProbeIntervalMs: merged.webhookProbeIntervalMs ?? 0,
    ...(merged.webhookProbeMaxIntervalMs === undefined ? {} : { webhookProbeMaxIntervalMs: merged.webhookProbeMaxIntervalMs }),
    webhookProbeJitterPercent: merged.webhookProbeJitterPercent ?? DEFAULT_CHANNEL_POLICY.webhookProbeJitterPercent ?? WEBHOOK_PROBE_JITTER_PERCENT,
  }
}

function enforceRequestBudget(tx: MatterTransaction, channel: AgentChannelRecord, at: number): void {
  const policy = policyOf(channel)
  const named = policy.requestWindows ?? []
  const legacy = policy.maxRequestsPerWindow !== undefined && policy.requestWindowMs !== undefined
  if (!legacy && named.length === 0) return
  const handoffs = tx.channelHandoffs.listByChannel(channel.id)
  if (legacy && policy.maxRequestsPerWindow !== undefined && policy.requestWindowMs !== undefined) {
    const windowStart = at - policy.requestWindowMs
    const recent = handoffs.filter(handoff => handoff.createdAt > windowStart && handoff.createdAt <= at).length
    if (recent >= policy.maxRequestsPerWindow) {
      throw new ChannelError("channel/rate-limited", `channel ${channel.id} allows ${String(policy.maxRequestsPerWindow)} new handoffs per ${String(policy.requestWindowMs)}ms; retry after the window opens`)
    }
  }
  for (const rule of named) {
    const windowStart = at - rule.windowMs
    const recent = handoffs.filter(handoff => handoff.createdAt > windowStart && handoff.createdAt <= at).length
    if (recent >= rule.maxRequests) {
      throw new ChannelError("channel/rate-limited", `channel ${channel.id} request quota ${JSON.stringify(rule.name)} allows ${String(rule.maxRequests)} new handoffs per ${String(rule.windowMs)}ms; retry after the window opens`)
    }
  }
}

interface NormalizedUsage { readonly tokenUnits?: number; readonly toolCalls?: number; readonly costMicros?: number; readonly source: string }

function normalizeUsage(input: ChannelUsageInput | undefined, requireMetrics: { readonly tokens: boolean; readonly tools: boolean; readonly cost: boolean }): NormalizedUsage | undefined {
  if (input === undefined) {
    if (requireMetrics.tokens || requireMetrics.tools || requireMetrics.cost) throw new ChannelError("channel/usage-required", "this channel has token/tool/cost budgets and requires explicit usage accounting for a completed attempt")
    return undefined
  }
  if (input === null || typeof input !== "object" || Array.isArray(input)) throw new ChannelError("channel/invalid-request", "usage must be an object")
  const metric = (key: "tokenUnits" | "toolCalls" | "costMicros"): number | undefined => {
    const value = (input as Record<string, unknown>)[key]
    if (value === undefined) return undefined
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new ChannelError("channel/invalid-request", `usage.${key} must be a non-negative safe integer`)
    return value
  }
  const tokenUnits = metric("tokenUnits")
  const toolCalls = metric("toolCalls")
  const costMicros = metric("costMicros")
  if (requireMetrics.tokens && tokenUnits === undefined) throw new ChannelError("channel/usage-required", "channel token budget requires reported usage.tokenUnits")
  if (requireMetrics.tools && toolCalls === undefined) throw new ChannelError("channel/usage-required", "channel tool-call budget requires reported usage.toolCalls")
  if (requireMetrics.cost && costMicros === undefined) throw new ChannelError("channel/usage-required", "channel cost budget requires reported usage.costMicros")
  if (tokenUnits === undefined && toolCalls === undefined && costMicros === undefined) throw new ChannelError("channel/invalid-request", "usage must report tokenUnits, toolCalls and/or costMicros")
  const rawSource = (input as { readonly source?: unknown }).source
  const source = typeof rawSource === "string" && rawSource.trim() !== "" ? rawSource.trim().slice(0, 120) : "unspecified"
  return { ...(tokenUnits === undefined ? {} : { tokenUnits }), ...(toolCalls === undefined ? {} : { toolCalls }), ...(costMicros === undefined ? {} : { costMicros }), source }
}

function rootRequestIdOf(handoff: ChannelHandoffRecord): string {
  return handoff.rootRequestMessageId ?? handoff.requestMessageId
}

function chainUsageTotals(tx: MatterTransaction, workspaceId: string, rootRequestMessageId: string): { readonly tokenUnits: number; readonly toolCalls: number; readonly costMicros: number } {
  let tokenUnits = 0
  let toolCalls = 0
  let costMicros = 0
  for (const row of tx.channelUsage.listByRoot(workspaceId, rootRequestMessageId)) {
    tokenUnits += row.tokenUnits ?? 0
    toolCalls += row.toolCalls ?? 0
    costMicros += row.costMicros ?? 0
  }
  return { tokenUnits, toolCalls, costMicros }
}

function enforceChainBudget(tx: MatterTransaction, channel: AgentChannelRecord, rootRequestMessageId: string): void {
  const policy = policyOf(channel)
  if (policy.maxTokensPerChain === undefined && policy.maxToolCallsPerChain === undefined && policy.maxCostMicrosPerChain === undefined) return
  const totals = chainUsageTotals(tx, channel.workspaceId, rootRequestMessageId)
  if (policy.maxTokensPerChain !== undefined && totals.tokenUnits >= policy.maxTokensPerChain) {
    throw new ChannelError("channel/budget-exhausted", `root request ${rootRequestMessageId} token budget is exhausted (${String(totals.tokenUnits)}/${String(policy.maxTokensPerChain)} reported token units)`)
  }
  if (policy.maxToolCallsPerChain !== undefined && totals.toolCalls >= policy.maxToolCallsPerChain) {
    throw new ChannelError("channel/budget-exhausted", `root request ${rootRequestMessageId} tool-call budget is exhausted (${String(totals.toolCalls)}/${String(policy.maxToolCallsPerChain)} reported calls)`)
  }
  if (policy.maxCostMicrosPerChain !== undefined && totals.costMicros >= policy.maxCostMicrosPerChain) {
    throw new ChannelError("channel/budget-exhausted", `root request ${rootRequestMessageId} cost budget is exhausted (${String(totals.costMicros)}/${String(policy.maxCostMicrosPerChain)} micro-USD)`)
  }
}

function recordAttemptUsage(tx: MatterTransaction, channel: AgentChannelRecord, handoff: ChannelHandoffRecord, input: ChannelUsageInput | undefined, at: number, requireForBudgets: boolean, emitEvent: (tx: MatterTransaction, type: string, entityKind: "channel" | "handoff", entityId: string, actorId: string, at: number, payload: Record<string, unknown>) => void): boolean {
  const policy = policyOf(channel)
  const normalized = normalizeUsage(input, requireForBudgets
    ? { tokens: policy.maxTokensPerChain !== undefined, tools: policy.maxToolCallsPerChain !== undefined, cost: policy.maxCostMicrosPerChain !== undefined }
    : { tokens: false, tools: false, cost: false })
  if (normalized === undefined) return false
  const rootRequestMessageId = rootRequestIdOf(handoff)
  const before = chainUsageTotals(tx, channel.workspaceId, rootRequestMessageId)
  const record: ChannelUsageRecord = {
    handoffId: handoff.id, workspaceId: channel.workspaceId, channelId: channel.id, attemptCount: handoff.attemptCount,
    rootRequestMessageId, ...normalized, recordedAt: at,
  }
  tx.channelUsage.insert(record)
  const after = chainUsageTotals(tx, channel.workspaceId, rootRequestMessageId)
  const tokensExhausted = policy.maxTokensPerChain !== undefined && before.tokenUnits < policy.maxTokensPerChain && after.tokenUnits >= policy.maxTokensPerChain
  const toolsExhausted = policy.maxToolCallsPerChain !== undefined && before.toolCalls < policy.maxToolCallsPerChain && after.toolCalls >= policy.maxToolCallsPerChain
  const costExhausted = policy.maxCostMicrosPerChain !== undefined && before.costMicros < policy.maxCostMicrosPerChain && after.costMicros >= policy.maxCostMicrosPerChain
  if (tokensExhausted || toolsExhausted || costExhausted) {
    emitEvent(tx, "channel/budget-exhausted", "channel", channel.id, handoff.assigneeId, at, {
      channelId: channel.id, handoffId: handoff.id, rootRequestMessageId,
      tokenUnits: after.tokenUnits, toolCalls: after.toolCalls, costMicros: after.costMicros,
      ...(policy.maxTokensPerChain === undefined ? {} : { maxTokensPerChain: policy.maxTokensPerChain }),
      ...(policy.maxToolCallsPerChain === undefined ? {} : { maxToolCallsPerChain: policy.maxToolCallsPerChain }),
      ...(policy.maxCostMicrosPerChain === undefined ? {} : { maxCostMicrosPerChain: policy.maxCostMicrosPerChain }),
    })
  }
  return tokensExhausted || toolsExhausted || costExhausted
}

const webhookView = (record: ChannelWebhookRecord): ChannelWebhookView => ({
  id: record.id, workspaceId: record.workspaceId, channelId: record.channelId, url: record.url, events: record.events, purpose: record.purpose,
  enabled: record.enabled, consecutiveFailures: record.consecutiveFailures, probeFailures: record.probeFailures,
  ...(record.nextProbeAt === undefined ? {} : { nextProbeAt: record.nextProbeAt }),
  createdBy: record.createdBy, createdAt: record.createdAt, updatedAt: record.updatedAt,
})

const webhookDeliveryView = (delivery: ChannelWebhookDeliveryRecord): ChannelWebhookDeliveryView => ({
  id: delivery.id, subscriptionId: delivery.subscriptionId, channelId: delivery.channelId, eventSeq: delivery.eventSeq, eventType: delivery.eventType,
  status: delivery.status, attemptCount: delivery.attemptCount, nextAttemptAt: delivery.nextAttemptAt,
  ...(delivery.lastAttemptAt === undefined ? {} : { lastAttemptAt: delivery.lastAttemptAt }),
  ...(delivery.lastHttpStatus === undefined ? {} : { lastHttpStatus: delivery.lastHttpStatus }),
  ...(delivery.lastError === undefined ? {} : { lastError: delivery.lastError }),
  ...(delivery.deliveredAt === undefined ? {} : { deliveredAt: delivery.deliveredAt }),
  replayCount: delivery.replayCount ?? 0,
  ...(delivery.lastReplayedAt === undefined ? {} : { lastReplayedAt: delivery.lastReplayedAt }),
})
const webhookAlertView = (record: ChannelWebhookAlertRecord): ChannelWebhookAlertView => {
  let payload: Record<string, unknown> = {}
  try {
    const parsed = JSON.parse(record.payloadJson) as unknown
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) payload = parsed as Record<string, unknown>
  } catch { /* malformed historical payload degrades to base identifiers only */ }
  const str = (key: string): string | undefined => typeof payload[key] === "string" ? payload[key] as string : undefined
  const num = (key: string): number | undefined => typeof payload[key] === "number" && Number.isFinite(payload[key] as number) ? payload[key] as number : undefined
  return {
    id: record.id, channelId: record.channelId, webhookId: record.subscriptionId, kind: record.kind, at: record.createdAt, ...(record.acknowledgedAt === undefined ? {} : { acknowledgedAt: record.acknowledgedAt }), ...(record.acknowledgedBy === undefined ? {} : { acknowledgedBy: record.acknowledgedBy }),
    ...(str("deliveryId") === undefined ? {} : { deliveryId: str("deliveryId") }),
    ...(str("eventType") === undefined ? {} : { eventType: str("eventType") }),
    ...(num("attemptCount") === undefined ? {} : { attemptCount: num("attemptCount") }),
    ...(num("probeAttempt") === undefined ? {} : { probeAttempt: num("probeAttempt") }),
    ...(num("probeFailures") === undefined ? {} : { probeFailures: num("probeFailures") }),
    ...(num("failedProbes") === undefined ? {} : { failedProbes: num("failedProbes") }),
    ...(num("consecutiveFailures") === undefined ? {} : { consecutiveFailures: num("consecutiveFailures") }),
    ...(num("threshold") === undefined ? {} : { threshold: num("threshold") }),
    ...(num("nominalDelayMs") === undefined ? {} : { nominalDelayMs: num("nominalDelayMs") }),
    ...(num("jitterMs") === undefined ? {} : { jitterMs: num("jitterMs") }),
    ...(num("delayMs") === undefined ? {} : { delayMs: num("delayMs") }),
    ...(typeof payload["capped"] === "boolean" ? { capped: payload["capped"] as boolean } : {}),
    ...(num("nextProbeAt") === undefined ? {} : { nextProbeAt: num("nextProbeAt") }),
    ...(num("lastHttpStatus") === undefined ? {} : { lastHttpStatus: num("lastHttpStatus") }),
    ...(str("lastError") === undefined ? {} : { lastError: str("lastError") }),
    ...(str("reason") === undefined ? {} : { reason: str("reason") }),
  }
}

function validWebhookUrl(raw: unknown, allowedHosts: ReadonlySet<string>): string {
  if (typeof raw !== "string" || raw.trim() === "" || raw.trim().length > 2048) throw new ChannelError("channel/invalid-request", "webhook url must be a non-empty string up to 2048 characters")
  let url: URL
  try { url = new URL(raw.trim()) } catch { throw new ChannelError("channel/invalid-request", "webhook url must be a valid absolute URL") }
  const loopback = isLoopbackWebhookHost(url.hostname)
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) throw new ChannelError("channel/invalid-request", "webhook url must use https (plain http is allowed only for loopback receivers)")
  if (url.username !== "" || url.password !== "") throw new ChannelError("channel/invalid-request", "webhook url must not embed credentials")
  if (!isWebhookHostnameAllowed(url.hostname, allowedHosts)) throw new ChannelError("channel/invalid-request", "webhook url target host must be public or explicitly allowed by deployment configuration")
  url.hash = ""
  return url.toString()
}

function validWebhookEvents(raw: unknown, purpose: ChannelWebhookPurpose = "business"): readonly string[] {
  if (raw === undefined) return ["*"]
  if (purpose === "alerts") {
    if (!Array.isArray(raw) || raw.length !== 1 || raw[0] !== "*") throw new ChannelError("channel/invalid-request", "alert notification subscriptions only accept events [\"*\"]")
    return ["*"]
  }
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 32) throw new ChannelError("channel/invalid-request", "webhook events must be a non-empty array of at most 32 names")
  const events: string[] = []
  for (const item of raw) {
    if (typeof item !== "string" || (item !== "*" && !/^(channel|handoff)\/[a-z0-9-]+$/.test(item))) throw new ChannelError("channel/invalid-request", `invalid webhook event filter: ${String(item)}`)
    if (!events.includes(item)) events.push(item)
  }
  return events.includes("*") ? ["*"] : events
}

function requireChannel(tx: MatterTransaction, channelId: string, workspaceId: string): AgentChannelRecord {
  const channel = tx.agentChannels.get(channelId)
  if (channel === undefined || channel.workspaceId !== workspaceId) {
    throw new ChannelError("channel/not-found", `no channel ${channelId}`)
  }
  return channel
}

function requireWritable(tx: MatterTransaction, channelId: string, workspaceId: string): AgentChannelRecord {
  const channel = requireChannel(tx, channelId, workspaceId)
  if (channel.archivedAt !== undefined) throw new ChannelError("channel/archived", `channel ${channelId} is archived`)
  return channel
}

function participant(tx: MatterTransaction, channelId: string, memberId: string): ChannelParticipantRecord {
  const row = tx.channelParticipants.get(channelId, memberId)
  if (row === undefined) throw new ChannelError("channel/forbidden", `member ${memberId} is not a participant of ${channelId}`)
  return row
}

function writableParticipant(tx: MatterTransaction, channelId: string, workspaceId: string, memberId: string): ChannelParticipantRecord {
  requireWritable(tx, channelId, workspaceId)
  const row = participant(tx, channelId, memberId)
  if (row.role === "observer") throw new ChannelError("channel/forbidden", `observer ${memberId} cannot write to ${channelId}`)
  return row
}

function channelOwner(tx: MatterTransaction, channelId: string, workspaceId: string, memberId: string): ChannelParticipantRecord {
  requireWritable(tx, channelId, workspaceId)
  const row = participant(tx, channelId, memberId)
  if (row.role !== "owner") throw new ChannelError("channel/forbidden", `only a channel owner may manage ${channelId}`)
  return row
}

function insertMessage(
  tx: MatterTransaction,
  channelId: string,
  senderId: string,
  kind: ChannelMessageRecord["kind"],
  bodyMd: string,
  at: number,
  replyToMessageId?: string,
  requestMessageId?: string,
): ChannelMessageRecord {
  const seq = tx.channelMessages.maxSeq(channelId) + 1
  const message: ChannelMessageRecord = {
    id: `MSG-${String(tx.sequences.next("agent_channel_message"))}`,
    channelId,
    seq,
    senderId,
    kind,
    bodyMd,
    ...(replyToMessageId === undefined ? {} : { replyToMessageId }),
    ...(requestMessageId === undefined ? {} : { requestMessageId }),
    createdAt: at,
  }
  tx.channelMessages.insert(message)
  return message
}

function backoff(policy: ChannelPolicy, attemptCount: number, now: number): number {
  const raw = policy.retryBaseMs * (2 ** Math.max(0, attemptCount - 1))
  return now + Math.min(policy.retryCapMs, raw)
}

function eventSummary(handoff: ChannelHandoffRecord, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    handoffId: handoff.id,
    channelId: handoff.channelId,
    requestMessageId: handoff.requestMessageId,
    rootRequestMessageId: rootRequestIdOf(handoff),
    chainDepth: handoff.chainDepth ?? 1,
    requesterId: handoff.requesterId,
    assigneeId: handoff.assigneeId,
    status: handoff.status,
    attemptNo: handoff.attemptCount,
    ...(handoff.leaseVersion > 0 ? { leaseVersion: handoff.leaseVersion } : {}),
    ...(handoff.resultMessageId === undefined ? {} : { resultMessageId: handoff.resultMessageId }),
    ...extra,
  }
}

/** Options for the service clock. */
export interface AgentChannelOptions {
  readonly now?: () => number
  readonly workspaceId?: string
  /** Deployment allowlist of non-public webhook hostnames (lowercase, without brackets or trailing dots). Empty or omitted denies all non-public targets. */
  readonly webhookAllowedHosts?: readonly string[]
  /**
   * When true, `addParticipant` verifies that the target is an active member of
   * the workspace. Transport and controller layers enable this; pure domain
   * callers can keep string-only ids for isolated tests.
   */
  readonly validateMembers?: boolean
}

export interface CreateChannelInput {
  readonly requestId: string
  readonly name: string
  readonly purposeMd?: string
  readonly policy?: Partial<ChannelPolicy>
}

export interface PostMessageInput {
  readonly requestId: string
  readonly channelId: string
  readonly bodyMd: string
  readonly replyToMessageId?: string
}

export interface RequestHandoffInput {
  readonly requestId: string
  readonly channelId: string
  readonly assigneeId: string
  readonly bodyMd: string
  readonly maxAttempts?: number
  /** Optional parent message in the same channel; nested requests consume one more causal depth than the parent's handoff chain. */
  readonly replyToMessageId?: string
}

export interface HandoffActionInput {
  readonly requestId: string
  readonly handoffId: string
}

export interface CompleteHandoffInput extends HandoffActionInput {
  readonly leaseVersion: number
  readonly bodyMd: string
  readonly usage?: ChannelUsageInput
  /** Actual runtime session id reported by the Worker; linked to handoff.linkedIssueId when present. */
  readonly sessionId?: string
  /** Runtime provider family (for example dsh or opencode). */
  readonly provider?: string
  /** Worker identity that executed the session; defaults to the caller member. */
  readonly workerId?: string
}

export interface FailHandoffInput extends HandoffActionInput {
  readonly leaseVersion: number
  readonly errorCode: string
  readonly errorMessage?: string
  readonly retryable: boolean
  readonly usage?: ChannelUsageInput
  /** Actual runtime session id reported by the Worker when execution failed after opening a session. */
  readonly sessionId?: string
  readonly provider?: string
  readonly workerId?: string
}

/** Assignee returns a live lease before any execution started; the handoff becomes claimable again without consuming an attempt. */
export interface ReleaseHandoffInput extends HandoffActionInput {
  readonly leaseVersion: number
}

export interface CancelHandoffInput extends HandoffActionInput {
  readonly handoffId: string
}

export interface RetryHandoffInput {
  readonly requestId: string
  readonly handoffId: string
  readonly bodyMd?: string
}

export interface PromoteHandoffInput {
  readonly requestId: string
  readonly handoffId: string
  readonly title?: string
  readonly issueType?: IssueType
  readonly priority?: IssuePriority
}

export interface UpdateWebhookInput {
  readonly channelId: string
  readonly webhookId: string
  readonly url?: string
  readonly events?: readonly string[]
}

export interface UpdatePolicyInput {
  readonly channelId: string
  /** Partial channel policy patch; optional fields may be cleared with null, omitted fields stay unchanged. */
  readonly policy: { readonly [K in keyof ChannelPolicy]?: ChannelPolicy[K] | null }
  readonly requestId?: string
}

export interface RegisterWebhookInput {
  readonly channelId: string
  readonly url: string
  /** Exact channel/handoff event types or ["*"]. Omit for all future channel events. */
  readonly events?: readonly string[]
  /** `business` forwards selected channel summaries; `alerts` forwards only non-secret internal operational alert events. Defaults to business. */
  readonly purpose?: ChannelWebhookPurpose
}

/** Webhook subscription view returned to callers after registration; never contains the signing secret. */
export interface ChannelWebhookView {
  readonly id: string
  readonly workspaceId: string
  readonly channelId: string
  readonly url: string
  readonly events: readonly string[]
  readonly purpose: ChannelWebhookPurpose
  readonly enabled: boolean
  /** Number of consecutive terminal dead deliveries; reset by a delivered result or explicit re-enable. */
  readonly consecutiveFailures: number
  /** Failed automatic recovery probes while disabled. */
  readonly probeFailures: number
  /** Scheduled next recovery probe domain time when an auto-disabled subscription has probing configured. */
  readonly nextProbeAt?: number
  readonly createdBy: string
  readonly createdAt: number
  readonly updatedAt: number
}

export interface ChannelWebhookDeliveryView {
  readonly id: string
  readonly subscriptionId: string
  readonly channelId: string
  readonly eventSeq: number
  readonly eventType: string
  readonly status: ChannelWebhookDeliveryRecord["status"]
  readonly attemptCount: number
  readonly nextAttemptAt: number
  readonly lastAttemptAt?: number
  readonly lastHttpStatus?: number
  readonly lastError?: string
  readonly deliveredAt?: number
  /** Lifetime count of owner-authorized manual replays. */
  readonly replayCount: number
  /** Domain time of the latest manual replay; a later manual replay must wait the cooldown once dead again. */
  readonly lastReplayedAt?: number
}

/** Non-secret operational alert projected from bounded webhook lifecycle history. */
export interface ChannelWebhookAlertView {
  readonly id: string
  readonly channelId: string
  readonly webhookId: string
  readonly kind: ChannelWebhookAlertKind
  readonly at: number
  readonly deliveryId?: string
  readonly eventType?: string
  readonly attemptCount?: number
  readonly probeAttempt?: number
  readonly probeFailures?: number
  readonly failedProbes?: number
  readonly consecutiveFailures?: number
  readonly threshold?: number
  readonly nominalDelayMs?: number
  readonly jitterMs?: number
  readonly delayMs?: number
  readonly capped?: boolean
  readonly nextProbeAt?: number
  readonly lastHttpStatus?: number
  readonly lastError?: string
  readonly reason?: string
  /** Present only after an owner acknowledges this alert; immutable once set. */
  readonly acknowledgedAt?: number
  readonly acknowledgedBy?: string
}

/** Worker request to surface one ACP/runtime permission prompt for human decision. */
export interface RuntimePermissionRequestInput {
  /** Deterministic client idempotency key for this ACP prompt/lease attempt. */
  readonly requestId: string
  readonly handoffId: string
  readonly leaseVersion: number
  readonly toolCallId?: string
  readonly toolKind?: string
  readonly toolTitle?: string
}

/** Sanitized governance read of the durable webhook-dispatcher leader lease; never a credential. */
export interface ChannelDispatcherHealthView {
  readonly state: "active" | "expired" | "released" | "unclaimed"
  readonly observedAt: number
  readonly remainingMs: number
  readonly leaderId?: string
  readonly fencingToken?: number
  readonly leaseExpiresAt?: number
  readonly acquiredAt?: number
  readonly renewedAt?: number
}

export type RuntimeApprovalView = ChannelApprovalRecord
export type RuntimeApprovalDecision = "approve" | "deny"
export type RuntimePermissionCancelReason = "aborted" | "runtime_closed" | "timed_out"

/** Worker withdrawal of its own undecided prompt; an already-issued decision is returned unchanged. */
export interface RuntimePermissionCancelInput {
  readonly handoffId: string
  readonly leaseVersion: number
  readonly approvalId: string
  readonly reason: RuntimePermissionCancelReason
}

/** Bound domain service. */
export interface AgentChannelService {
  createChannel(actor: ChannelMember, input: CreateChannelInput): AgentChannelRecord
  listChannels(actor: ChannelMember): readonly AgentChannelRecord[]
  getChannel(actor: ChannelMember, channelId: string): { readonly channel: AgentChannelRecord; readonly participants: readonly ChannelParticipantRecord[] }
  addParticipant(actor: ChannelMember, channelId: string, memberId: string, role: Exclude<ChannelParticipantRole, "owner">): ChannelParticipantRecord
  setParticipantRole(actor: ChannelMember, channelId: string, memberId: string, role: Exclude<ChannelParticipantRole, "owner">): ChannelParticipantRecord
  removeParticipant(actor: ChannelMember, channelId: string, memberId: string): boolean
  archiveChannel(actor: ChannelMember, channelId: string): AgentChannelRecord
  pauseChannel(actor: ChannelMember, channelId: string): AgentChannelRecord
  resumeChannel(actor: ChannelMember, channelId: string): AgentChannelRecord
  postMessage(actor: ChannelMember, input: PostMessageInput): ChannelMessageRecord
  readMessages(actor: ChannelMember, channelId: string, options?: { readonly since?: number; readonly limit?: number }): { readonly messages: readonly ChannelMessageRecord[]; readonly nextSeq: number; readonly cursor: ChannelCursorRecord }
  ackMessages(actor: ChannelMember, channelId: string, throughSeq: number): ChannelCursorRecord
  getCursor(actor: ChannelMember, channelId: string): ChannelCursorRecord
  requestHandoff(actor: ChannelMember, input: RequestHandoffInput): { readonly message: ChannelMessageRecord; readonly handoff: ChannelHandoffRecord }
  getHandoff(actor: ChannelMember, handoffId: string): ChannelHandoffRecord
  /** Read all handoffs in a channel for UI/review after participant authorization. */
  listHandoffs(actor: ChannelMember, channelId: string): readonly ChannelHandoffRecord[]
  /** Read explicit usage ledger entries for a channel after participant authorization. */
  listUsage(actor: ChannelMember, channelId: string): readonly ChannelUsageRecord[]
  /** Register an owner-managed signed webhook; the random signing secret is returned only in this result. */
  registerWebhook(actor: ChannelMember, input: RegisterWebhookInput): { readonly webhook: ChannelWebhookView; readonly signingSecret: string }
  listWebhooks(actor: ChannelMember, channelId: string): readonly ChannelWebhookView[]
  rotateWebhookSecret(actor: ChannelMember, channelId: string, webhookId: string): { readonly webhook: ChannelWebhookView; readonly signingSecret: string }
  updatePolicy(actor: ChannelMember, input: UpdatePolicyInput): AgentChannelRecord
  updateWebhook(actor: ChannelMember, input: UpdateWebhookInput): ChannelWebhookView
  setWebhookEnabled(actor: ChannelMember, channelId: string, webhookId: string, enabled: boolean): ChannelWebhookView
  removeWebhook(actor: ChannelMember, channelId: string, webhookId: string): boolean
  listWebhookDeliveries(actor: ChannelMember, channelId: string): readonly ChannelWebhookDeliveryView[]
  /** Read bounded non-secret webhook operational alerts newest-first after participant authorization. */
  listWebhookAlerts(actor: ChannelMember, channelId: string, options?: { readonly limit?: number }): readonly ChannelWebhookAlertView[]
  /** Channel-owner governance read of the durable dispatcher lease; expiry is evaluated at the domain clock without mutating it. */
  getDispatcherHealth(actor: ChannelMember, channelId: string): ChannelDispatcherHealthView
  /** Owner acknowledgement is immutable/idempotent and emits one non-secret audit event only on the first acknowledgement. */
  acknowledgeWebhookAlert(actor: ChannelMember, channelId: string, alertId: string): ChannelWebhookAlertView
  /** Requeue a terminal dead delivery under the same delivery id/event while its subscription exists. */
  replayWebhookDelivery(actor: ChannelMember, channelId: string, deliveryId: string): ChannelWebhookDeliveryView
  /** Assignee Worker opens a bounded pending human permission request for its live leased attempt. */
  requestPermission(actor: ChannelMember, input: RuntimePermissionRequestInput): RuntimeApprovalView
  /** Worker polls the decision for its own request; approved is only usable while that exact lease remains live. */
  permissionDecision(actor: ChannelMember, handoffId: string, leaseVersion: number, approvalId: string): RuntimeApprovalView
  /** Worker withdraws an undecided prompt when its runtime exits, the task aborts, or its local wait ends. */
  cancelPermission(actor: ChannelMember, input: RuntimePermissionCancelInput): RuntimeApprovalView
  /** Channel participants read bounded recent approvals newest pending first; expiry and lease loss are reconciled lazily. */
  listApprovals(actor: ChannelMember, channelId: string, options?: { readonly limit?: number }): readonly RuntimeApprovalView[]
  /** Owner decides a live pending allow-once/deny; repeated same decision is idempotent only while still valid. */
  decideApproval(actor: ChannelMember, channelId: string, approvalId: string, decision: RuntimeApprovalDecision): RuntimeApprovalView
  /** Worker register/refresh its identity on the channel worker plane. */
  registerWorker(actor: ChannelMember, input?: { readonly workerId?: string; readonly runtime?: string }): ChannelWorkerRecord
  /** Refresh one registered worker's presence heartbeat. */
  heartbeatWorker(actor: ChannelMember, input?: { readonly workerId?: string; readonly runtime?: string }): ChannelWorkerRecord
  /** List channel worker participants with live online/offline presence (offline after the TTL). */
  listWorkers(actor: ChannelMember, channelId: string): readonly ChannelWorkerView[]
  inbox(actor: ChannelMember): readonly ChannelHandoffRecord[]
  accept(actor: ChannelMember, input: HandoffActionInput): ChannelHandoffRecord
  heartbeat(actor: ChannelMember, handoffId: string, leaseVersion: number): ChannelHandoffRecord
  complete(actor: ChannelMember, input: CompleteHandoffInput): { readonly handoff: ChannelHandoffRecord; readonly message: ChannelMessageRecord }
  fail(actor: ChannelMember, input: FailHandoffInput): ChannelHandoffRecord
  /** Release an unexecuted lease back to the queue without consuming an attempt. */
  release(actor: ChannelMember, input: ReleaseHandoffInput): ChannelHandoffRecord
  cancel(actor: ChannelMember, input: CancelHandoffInput): ChannelHandoffRecord
  retry(actor: ChannelMember, input: RetryHandoffInput): { readonly message: ChannelMessageRecord; readonly handoff: ChannelHandoffRecord }
  /** Explicitly reference existing project work; copies no title/status and performs no sync. */
  linkIssue(actor: ChannelMember, handoffId: string, issueId: string): ChannelHandoffRecord
  linkDocument(actor: ChannelMember, handoffId: string, documentId: string): ChannelHandoffRecord
  /** Explicitly create a new Issue from the request message and store only its id on the handoff. */
  promoteToIssue(actor: ChannelMember, input: PromoteHandoffInput): { readonly issue: IssueRecord; readonly handoff: ChannelHandoffRecord }
  releaseDue(now?: number): readonly ChannelHandoffRecord[]
  recoverExpired(now?: number): readonly ChannelHandoffRecord[]
}

const approvalView = (record: ChannelApprovalRecord): RuntimeApprovalView => ({ ...record })

/** Normalize bounded non-content permission labels (tool title/kind may help a human, never persisted to outbox). */
function permissionLabel(value: string | undefined, name: string, max: number): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== "string") throw new ChannelError("channel/invalid-request", `${name} must be a string`)
  const normalized = value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max)
  return normalized === "" ? undefined : normalized
}

function reportedSession(input: {
  readonly sessionId?: string
  readonly provider?: string
  readonly workerId?: string
}, actorId: string): { readonly sessionId: string; readonly provider: string; readonly workerId: string } | undefined {
  if (input.sessionId === undefined) return undefined
  const sessionId = input.sessionId.trim()
  if (sessionId === "" || sessionId.length > 256) throw new ChannelError("channel/invalid-request", "sessionId must be 1..256 characters")
  const provider = (input.provider ?? "unknown").trim()
  if (provider === "" || provider.length > 64) throw new ChannelError("channel/invalid-request", "provider must be 1..64 characters")
  const workerId = (input.workerId ?? actorId).trim()
  if (workerId === "" || workerId.length > 128) throw new ChannelError("channel/invalid-request", "workerId must be 1..128 characters")
  return { sessionId, provider, workerId }
}

/**
 * Bind Agent Channel operations to one database.
 * @param db - open Matter database.
 * @param options - clock override.
 * @returns the service.
 */
export function createAgentChannelService(db: MatterDb, options: AgentChannelOptions = {}): AgentChannelService {
  const now = options.now ?? Date.now
  const workspaceId = options.workspaceId ?? "default"
  const webhookAllowedHosts = normalizeWebhookAllowedHosts(options.webhookAllowedHosts)

  const emit = (tx: MatterTransaction, type: string, entityKind: "channel" | "message" | "handoff", entityId: string, actorId: string, at: number, payload: Record<string, unknown>): void => {
    if (Buffer.byteLength(JSON.stringify(payload), "utf8") > MAX_OUTBOX_PAYLOAD_BYTES) {
      throw new ChannelError("channel/invalid-request", `event ${type} payload exceeds ${String(MAX_OUTBOX_PAYLOAD_BYTES)} bytes`)
    }
    tx.outbox.append({ type, entityKind, entityId, rev: 1, actorId, at, payload })
  }

  const approvalLeaseLive = (tx: MatterTransaction, approval: ChannelApprovalRecord, at: number): boolean => {
    const handoff = tx.channelHandoffs.get(approval.handoffId)
    return handoff !== undefined && handoff.workspaceId === approval.workspaceId && handoff.channelId === approval.channelId
      && handoff.status === "leased" && handoff.leaseVersion === approval.leaseVersion && handoff.leaseExpiresAt !== undefined && handoff.leaseExpiresAt > at
  }

  /** Close one pending prompt on expiry or lease loss. Owner decisions are historical and never rewritten by reads. */
  const reconcileApproval = (tx: MatterTransaction, approval: ChannelApprovalRecord, actorId: string, at: number): RuntimeApprovalView => {
    if (approval.status !== "pending") return approvalView(approval)
    let closed: ChannelApprovalRecord | undefined
    let reason: string | undefined
    if (approval.expiresAt <= at) {
      closed = { ...approval, status: "expired", decidedAt: at }
      reason = "expired"
    } else if (!approvalLeaseLive(tx, approval, at)) {
      closed = { ...approval, status: "canceled", decidedAt: at }
      reason = "lease_lost"
    }
    if (closed === undefined) return approvalView(approval)
    tx.channelApprovals.replace(closed)
    emit(tx, "handoff/approval-closed", "handoff", closed.handoffId, actorId, at, {
      channelId: closed.channelId, handoffId: closed.handoffId, approvalId: closed.id, leaseVersion: closed.leaseVersion, status: closed.status, reason, at,
    })
    return approvalView(closed)
  }

  /** Effective allow-once check for a Worker retry/redeem; invalid approvals close lazily without rewriting other history. */
  const effectiveApprovalForWorker = (tx: MatterTransaction, approval: ChannelApprovalRecord, actorId: string, at: number): RuntimeApprovalView => {
    const current = reconcileApproval(tx, approval, actorId, at)
    if (current.status !== "approved") return current
    if (approvalLeaseLive(tx, current, at) && current.expiresAt > at) return current
    const status: ChannelApprovalStatus = current.expiresAt <= at ? "expired" : "canceled"
    const closed: ChannelApprovalRecord = { ...current, status, decidedAt: current.decidedAt }
    tx.channelApprovals.replace(closed)
    emit(tx, "handoff/approval-closed", "handoff", closed.handoffId, actorId, at, {
      channelId: closed.channelId, handoffId: closed.handoffId, approvalId: closed.id, leaseVersion: closed.leaseVersion, status, reason: status === "expired" ? "expired" : "lease_lost", at,
    })
    return approvalView(closed)
  }

  const createHandoff = (
    tx: MatterTransaction,
    channel: AgentChannelRecord,
    requesterId: string,
    assigneeId: string,
    bodyMd: string,
    at: number,
    maxAttemptsInput?: number,
    chain?: { readonly replyToMessageId?: string; readonly rootRequestMessageId?: string; readonly chainDepth?: number },
  ): { readonly message: ChannelMessageRecord; readonly handoff: ChannelHandoffRecord } => {
    if (channel.pausedAt !== undefined) throw new ChannelError("channel/paused", `channel ${channel.id} is paused by an owner`)
    enforceRequestBudget(tx, channel, at)
    const policy = policyOf(channel)
    const maxAttempts = maxAttemptsInput ?? policy.maxAttempts
    if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > MAX_HANDOFF_ATTEMPTS) {
      throw new ChannelError("channel/invalid-request", `maxAttempts must be an integer from 1 to ${String(MAX_HANDOFF_ATTEMPTS)}`)
    }
    const parent = chain?.replyToMessageId === undefined ? undefined : tx.channelMessages.get(chain.replyToMessageId)
    if (chain?.replyToMessageId !== undefined && (parent === undefined || parent.channelId !== channel.id)) {
      throw new ChannelError("channel/invalid-request", "replyToMessageId must reference a message in the same channel")
    }
    let rootRequestMessageId = chain?.rootRequestMessageId
    let chainDepth = chain?.chainDepth
    if (rootRequestMessageId === undefined && parent !== undefined) {
      let cursor: ChannelMessageRecord | undefined = parent
      const seen = new Set<string>()
      let parentHandoff: ChannelHandoffRecord | undefined
      while (cursor !== undefined && !seen.has(cursor.id)) {
        seen.add(cursor.id)
        parentHandoff = tx.channelHandoffs.getByRequestMessage(cursor.id)
        if (parentHandoff !== undefined) break
        cursor = cursor.replyToMessageId === undefined ? undefined : tx.channelMessages.get(cursor.replyToMessageId)
      }
      // Migrated results predating replyToMessageId links still carry the immediate request id.
      parentHandoff ??= parent.requestMessageId === undefined ? undefined : tx.channelHandoffs.getByRequestMessage(parent.requestMessageId)
      if (parentHandoff !== undefined) {
        rootRequestMessageId = rootRequestIdOf(parentHandoff)
        chainDepth = (parentHandoff.chainDepth ?? 1) + 1
      }
    }
    chainDepth ??= 1
    if (policy.maxRequestDepth !== undefined && chainDepth > policy.maxRequestDepth) {
      throw new ChannelError("channel/depth-exceeded", `request chain depth ${String(chainDepth)} exceeds policy.maxRequestDepth ${String(policy.maxRequestDepth)}`)
    }
    if (rootRequestMessageId !== undefined) enforceChainBudget(tx, channel, rootRequestMessageId)
    const message = insertMessage(tx, channel.id, requesterId, "request", requireBody(bodyMd, "bodyMd"), at, parent?.id, rootRequestMessageId)
    rootRequestMessageId ??= message.id
    const handoff: ChannelHandoffRecord = {
      id: `DSP-${String(tx.sequences.next("agent_channel_handoff"))}`,
      workspaceId: channel.workspaceId,
      channelId: channel.id,
      requestMessageId: message.id,
      rootRequestMessageId,
      chainDepth,
      requesterId,
      assigneeId,
      status: "queued",
      attemptCount: 0,
      maxAttempts,
      leaseVersion: 0,
      createdAt: at,
      updatedAt: at,
    }
    tx.channelHandoffs.insert(handoff)
    emit(tx, "handoff/queued", "handoff", handoff.id, requesterId, at, eventSummary(handoff, { messageId: message.id }))
    return { message, handoff }
  }

  return {
    createChannel(actor, input) {
      const requestId = requireRequestId(input.requestId)
      const name = requireBody(input.name, "name").trim()
      const policy = parsePolicy(input.policy)
      return db.transaction((tx) => {
        const scope = `agent-channel.create:${actor.memberId}`
        const cached = tx.idempotency.get(scope, requestId)
        if (cached !== undefined) return JSON.parse(cached) as AgentChannelRecord
        requireAction(actor, "channel.manage")
        const at = now()
        const channel: AgentChannelRecord = {
          id: `CHN-${String(tx.sequences.next("agent_channel"))}`,
          workspaceId: workspaceId,
          name,
          ...(input.purposeMd === undefined ? {} : { purposeMd: input.purposeMd }),
          policyJson: JSON.stringify(policy),
          createdBy: actor.memberId,
          createdAt: at,
        }
        tx.agentChannels.insert(channel)
        tx.channelParticipants.add({ channelId: channel.id, memberId: actor.memberId, role: "owner", joinedAt: at })
        tx.idempotency.put(scope, requestId, JSON.stringify(channel), at)
        emit(tx, "channel/created", "channel", channel.id, actor.memberId, at, { channelId: channel.id, createdBy: actor.memberId })
        return channel
      })
    },

    listChannels(actor) {
      requireAction(actor, "channel.read")
      return db.read(tx => tx.agentChannels.listForMember(workspaceId, actor.memberId))
    },

    getChannel(actor, channelId) {
      requireAction(actor, "channel.read")
      return db.read((tx) => {
        const channel = requireChannel(tx, channelId, workspaceId)
        participant(tx, channelId, actor.memberId)
        return { channel, participants: tx.channelParticipants.list(channelId) }
      })
    },

    addParticipant(actor, channelId, memberId, role) {
      if (role !== "worker" && role !== "observer") throw new ChannelError("channel/invalid-request", "role must be worker or observer")
      if (typeof memberId !== "string" || memberId.trim() === "" || memberId.length > 200) throw new ChannelError("channel/invalid-request", "memberId must be non-empty and at most 200 characters")
      return db.transaction((tx) => {
        requireAction(actor, "channel.manage")
        const channel = requireWritable(tx, channelId, workspaceId)
        if (options.validateMembers === true) {
          const membership = tx.workspaces.getMember(workspaceId, memberId)
          const account = tx.users.get(memberId)
          if (membership === undefined || account === undefined || account.status !== "active") {
            throw new ChannelError("channel/not-found", `member ${memberId} is not an active workspace member`)
          }
        }
        channelOwner(tx, channelId, channel.workspaceId, actor.memberId)
        const existing = tx.channelParticipants.get(channelId, memberId)
        if (existing !== undefined) {
          if (existing.role === role) return existing
          throw new ChannelError("channel/conflict", `member ${memberId} is already a participant`)
        }
        const at = now()
        const record: ChannelParticipantRecord = { channelId, memberId, role, joinedAt: at }
        tx.channelParticipants.add(record)
        emit(tx, "channel/participant-added", "channel", channelId, actor.memberId, at, { channelId, memberId, role })
        return record
      })
    },

    setParticipantRole(actor, channelId, memberId, role) {
      if (role !== "worker" && role !== "observer") throw new ChannelError("channel/invalid-request", "role must be worker or observer")
      return db.transaction((tx) => {
        requireAction(actor, "channel.manage")
        const channel = requireWritable(tx, channelId, workspaceId)
        channelOwner(tx, channelId, channel.workspaceId, actor.memberId)
        const current = participant(tx, channelId, memberId)
        if (current.role === "owner") throw new ChannelError("channel/invalid-request", "cannot demote the channel owner")
        tx.channelParticipants.setRole(channelId, memberId, role)
        const at = now()
        emit(tx, "channel/participant-role", "channel", channelId, actor.memberId, at, { channelId, memberId, role })
        return { ...current, role }
      })
    },

    removeParticipant(actor, channelId, memberId) {
      return db.transaction((tx) => {
        requireAction(actor, "channel.manage")
        const channel = requireWritable(tx, channelId, workspaceId)
        channelOwner(tx, channelId, channel.workspaceId, actor.memberId)
        const current = participant(tx, channelId, memberId)
        if (current.role === "owner") throw new ChannelError("channel/invalid-request", "cannot remove the channel owner")
        const removed = tx.channelParticipants.remove(channelId, memberId)
        if (removed) emit(tx, "channel/participant-removed", "channel", channelId, actor.memberId, now(), { channelId, memberId })
        return removed
      })
    },

    archiveChannel(actor, channelId) {
      return db.transaction((tx) => {
        requireAction(actor, "channel.manage")
        const channel = requireWritable(tx, channelId, workspaceId)
        channelOwner(tx, channelId, channel.workspaceId, actor.memberId)
        const at = now()
        tx.agentChannels.setArchived(channelId, at)
        emit(tx, "channel/archived", "channel", channelId, actor.memberId, at, { channelId, archivedBy: actor.memberId })
        return { ...channel, archivedAt: at }
      })
    },

    pauseChannel(actor, channelId) {
      return db.transaction((tx) => {
        requireAction(actor, "channel.manage")
        const channel = requireChannel(tx, channelId, workspaceId)
        channelOwner(tx, channelId, channel.workspaceId, actor.memberId)
        if (channel.pausedAt !== undefined) return channel
        const at = now()
        tx.agentChannels.setPaused(channelId, at)
        const updated: AgentChannelRecord = { ...channel, pausedAt: at }
        emit(tx, "channel/paused", "channel", channelId, actor.memberId, at, { channelId, pausedBy: actor.memberId })
        return updated
      })
    },

    resumeChannel(actor, channelId) {
      return db.transaction((tx) => {
        requireAction(actor, "channel.manage")
        const channel = requireChannel(tx, channelId, workspaceId)
        channelOwner(tx, channelId, channel.workspaceId, actor.memberId)
        if (channel.pausedAt === undefined) return channel
        const at = now()
        tx.agentChannels.setPaused(channelId, undefined)
        const { pausedAt: _pausedAt, ...resumed } = channel
        emit(tx, "channel/resumed", "channel", channelId, actor.memberId, at, { channelId, resumedBy: actor.memberId })
        return resumed
      })
    },

    postMessage(actor, input) {
      const requestId = requireRequestId(input.requestId)
      const body = requireBody(input.bodyMd, "bodyMd")
      return db.transaction((tx) => {
        const scope = `agent-channel.post:${input.channelId}:${actor.memberId}`
        const cached = tx.idempotency.get(scope, requestId)
        if (cached !== undefined) return JSON.parse(cached) as ChannelMessageRecord
        requireAction(actor, "channel.post")
        writableParticipant(tx, input.channelId, workspaceId, actor.memberId)
        let replyTo: ChannelMessageRecord | undefined
        let requestMessageId: string | undefined
        if (input.replyToMessageId !== undefined) {
          replyTo = tx.channelMessages.get(input.replyToMessageId)
          if (replyTo === undefined || replyTo.channelId !== input.channelId) {
            throw new ChannelError("channel/invalid-request", "replyToMessageId must reference a message in the same channel")
          }
          requestMessageId = replyTo.requestMessageId ?? (replyTo.kind === "request" ? replyTo.id : undefined)
        }
        const at = now()
        const kind = replyTo === undefined ? "message" : "reply"
        const message = insertMessage(tx, input.channelId, actor.memberId, kind, body, at, replyTo?.id, requestMessageId)
        tx.idempotency.put(scope, requestId, JSON.stringify(message), at)
        emit(tx, "channel/message", "message", message.id, actor.memberId, at, {
          channelId: message.channelId,
          messageId: message.id,
          seq: message.seq,
          kind: message.kind,
          senderId: message.senderId,
          ...(message.replyToMessageId === undefined ? {} : { replyToMessageId: message.replyToMessageId }),
          ...(message.requestMessageId === undefined ? {} : { requestMessageId: message.requestMessageId }),
        })
        return message
      })
    },

    readMessages(actor, channelId, readOptions = {}) {
      requireAction(actor, "channel.read")
      const since = typeof readOptions.since === "number" && Number.isFinite(readOptions.since) ? Math.max(0, Math.floor(readOptions.since)) : 0
      const limitRaw = typeof readOptions.limit === "number" && Number.isFinite(readOptions.limit) ? Math.floor(readOptions.limit) : 50
      const limit = Math.min(100, Math.max(1, limitRaw))
      return db.transaction((tx) => {
        requireChannel(tx, channelId, workspaceId)
        participant(tx, channelId, actor.memberId)
        const head = tx.channelMessages.maxSeq(channelId)
        const boundedSince = Math.min(since, head)
        const messages = tx.channelMessages.list(channelId, boundedSince, limit)
        const last = messages.at(-1)?.seq ?? boundedSince
        const current = tx.channelCursors.get(channelId, actor.memberId)
        const at = now()
        const cursor: ChannelCursorRecord = {
          channelId,
          memberId: actor.memberId,
          lastReadSeq: Math.min(head, Math.max(current?.lastReadSeq ?? 0, last)),
          lastAckedSeq: current?.lastAckedSeq ?? 0,
          updatedAt: at,
        }
        tx.channelCursors.put(cursor)
        return { messages, nextSeq: last, cursor }
      })
    },

    ackMessages(actor, channelId, throughSeq) {
      requireAction(actor, "channel.read")
      if (!Number.isSafeInteger(throughSeq) || throughSeq < 0) throw new ChannelError("channel/invalid-request", "throughSeq must be a non-negative integer")
      return db.transaction((tx) => {
        requireChannel(tx, channelId, workspaceId)
        participant(tx, channelId, actor.memberId)
        if (throughSeq > tx.channelMessages.maxSeq(channelId)) throw new ChannelError("channel/invalid-request", "throughSeq exceeds the channel head")
        const current = tx.channelCursors.get(channelId, actor.memberId)
        const cursor: ChannelCursorRecord = {
          channelId,
          memberId: actor.memberId,
          lastReadSeq: Math.max(current?.lastReadSeq ?? 0, throughSeq),
          lastAckedSeq: Math.max(current?.lastAckedSeq ?? 0, throughSeq),
          updatedAt: now(),
        }
        tx.channelCursors.put(cursor)
        return cursor
      })
    },

    getCursor(actor, channelId) {
      requireAction(actor, "channel.read")
      return db.read((tx) => {
        requireChannel(tx, channelId, workspaceId)
        participant(tx, channelId, actor.memberId)
        return tx.channelCursors.get(channelId, actor.memberId) ?? {
          channelId, memberId: actor.memberId, lastReadSeq: 0, lastAckedSeq: 0, updatedAt: 0,
        }
      })
    },

    requestHandoff(actor, input) {
      const requestId = requireRequestId(input.requestId)
      const body = requireBody(input.bodyMd, "bodyMd")
      return db.transaction((tx) => {
        const scope = `agent-channel.request:${input.channelId}:${actor.memberId}`
        const cached = tx.idempotency.get(scope, requestId)
        if (cached !== undefined) return JSON.parse(cached) as { readonly message: ChannelMessageRecord; readonly handoff: ChannelHandoffRecord }
        requireAction(actor, "channel.post")
        const channel = requireWritable(tx, input.channelId, workspaceId)
        writableParticipant(tx, input.channelId, workspaceId, actor.memberId)
        const assignee = participant(tx, input.channelId, input.assigneeId)
        if (assignee.role === "observer") throw new ChannelError("channel/invalid-request", "cannot assign a handoff to an observer")
        if (input.assigneeId === actor.memberId) throw new ChannelError("channel/invalid-request", "requester and assignee must differ")
        const at = now()
        const created = createHandoff(tx, channel, actor.memberId, input.assigneeId, body, at, input.maxAttempts, input.replyToMessageId === undefined ? undefined : { replyToMessageId: input.replyToMessageId })
        tx.idempotency.put(scope, requestId, JSON.stringify(created), at)
        return created
      })
    },

    getHandoff(actor, handoffId) {
      requireAction(actor, "channel.read")
      return db.read((tx) => {
        const handoff = tx.channelHandoffs.get(handoffId)
        if (handoff === undefined || handoff.workspaceId !== workspaceId) throw new ChannelError("handoff/not-found", `no handoff ${handoffId}`)
        participant(tx, handoff.channelId, actor.memberId)
        return handoff
      })
    },

    listHandoffs(actor, channelId) {
      requireAction(actor, "channel.read")
      return db.read((tx) => {
        requireChannel(tx, channelId, workspaceId)
        participant(tx, channelId, actor.memberId)
        return tx.channelHandoffs.listByChannel(channelId)
      })
    },

    listUsage(actor, channelId) {
      requireAction(actor, "channel.read")
      return db.read((tx) => {
        requireChannel(tx, channelId, workspaceId)
        participant(tx, channelId, actor.memberId)
        return tx.channelUsage.listByChannel(workspaceId, channelId)
      })
    },

    registerWebhook(actor, input) {
      const url = validWebhookUrl(input.url, webhookAllowedHosts)
      if (input.purpose !== undefined && input.purpose !== "business" && input.purpose !== "alerts") throw new ChannelError("channel/invalid-request", "webhook purpose must be business or alerts")
      const purpose: ChannelWebhookPurpose = input.purpose ?? "business"
      const events = validWebhookEvents(input.events, purpose)
      return db.transaction((tx) => {
        requireAction(actor, "channel.manage")
        const channel = requireChannel(tx, input.channelId, workspaceId)
        channelOwner(tx, channel.id, channel.workspaceId, actor.memberId)
        if (tx.channelWebhooks.listSubscriptions(workspaceId, channel.id).length >= 10) throw new ChannelError("channel/invalid-request", "a channel may have at most 10 webhook subscriptions")
        const at = now()
        const head = tx.outbox.head()
        const secret = `whsec_${randomBytes(32).toString("base64url")}`
        const record: ChannelWebhookRecord = {
          id: `WHK-${String(tx.sequences.next("agent_channel_webhook"))}`, workspaceId, channelId: channel.id, url, events, purpose, secret,
          enabled: true, startSeq: head, lastScannedSeq: head, createdBy: actor.memberId, createdAt: at, updatedAt: at, consecutiveFailures: 0, probeFailures: 0,
        }
        tx.channelWebhooks.insertSubscription(record)
        return { webhook: webhookView(record), signingSecret: secret }
      })
    },

    listWebhooks(actor, channelId) {
      requireAction(actor, "channel.read")
      return db.read((tx) => {
        requireChannel(tx, channelId, workspaceId)
        participant(tx, channelId, actor.memberId)
        return tx.channelWebhooks.listSubscriptions(workspaceId, channelId).map(webhookView)
      })
    },

    rotateWebhookSecret(actor, channelId, webhookId) {
      return db.transaction((tx) => {
        requireAction(actor, "channel.manage")
        const channel = requireChannel(tx, channelId, workspaceId)
        channelOwner(tx, channelId, channel.workspaceId, actor.memberId)
        const existing = tx.channelWebhooks.getSubscription(webhookId)
        if (existing === undefined || existing.workspaceId !== workspaceId || existing.channelId !== channelId) {
          throw new ChannelError("webhook/not-found", `no webhook subscription ${webhookId} in ${channelId}`)
        }
        const at = now()
        const secret = `whsec_${randomBytes(32).toString("base64url")}`
        if (!tx.channelWebhooks.rotateSubscriptionSecret(webhookId, secret, at)) throw new ChannelError("webhook/invalid-state", `webhook subscription ${webhookId} could not be rotated`)
        const updated: ChannelWebhookRecord = { ...existing, secret, updatedAt: at }
        // Only the returned signed view carries the new one-time secret; no secret enters outbox payloads or read models.
        return { webhook: webhookView(updated), signingSecret: secret }
      })
    },

    updateWebhook(actor, input) {
      return db.transaction((tx) => {
        requireAction(actor, "channel.manage")
        const channel = requireChannel(tx, input.channelId, workspaceId)
        channelOwner(tx, input.channelId, channel.workspaceId, actor.memberId)
        const existing = tx.channelWebhooks.getSubscription(input.webhookId)
        if (existing === undefined || existing.workspaceId !== workspaceId || existing.channelId !== input.channelId) throw new ChannelError("webhook/not-found", `no webhook subscription ${input.webhookId} in ${input.channelId}`)
        if (input.url === undefined && input.events === undefined) throw new ChannelError("channel/invalid-request", "updateWebhook requires url and/or events")
        const url = input.url === undefined ? existing.url : validWebhookUrl(input.url, webhookAllowedHosts)
        const events = input.events === undefined ? existing.events : validWebhookEvents(input.events, existing.purpose)
        const changedFields = [...(url === existing.url ? [] : ["url"]), ...(JSON.stringify(events) === JSON.stringify(existing.events) ? [] : ["events"])]
        if (changedFields.length === 0) return webhookView(existing)
        const at = now()
        if (!tx.channelWebhooks.updateSubscriptionConfig(existing.id, url, events, at)) throw new ChannelError("webhook/invalid-state", `webhook subscription ${existing.id} could not be updated`)
        const updated: ChannelWebhookRecord = { ...existing, url, events, updatedAt: at }
        emit(tx, "channel/webhook-updated", "channel", input.channelId, actor.memberId, at, { channelId: input.channelId, webhookId: existing.id, changedFields, at })
        return webhookView(updated)
      })
    },

    updatePolicy(actor, input) {
      const requestId = input.requestId === undefined ? undefined : requireRequestId(input.requestId)
      return db.transaction((tx) => {
        requireAction(actor, "channel.manage")
        const channel = requireChannel(tx, input.channelId, workspaceId)
        channelOwner(tx, input.channelId, channel.workspaceId, actor.memberId)
        const scope = `agent-channel.policy:${input.channelId}:${actor.memberId}`
        if (requestId !== undefined) {
          const cached = tx.idempotency.get(scope, requestId)
          if (cached !== undefined) return JSON.parse(cached) as AgentChannelRecord
        }
        const patch = input.policy as Record<string, unknown>
        if (patch === null || typeof patch !== "object" || Array.isArray(patch)) throw new ChannelError("channel/invalid-request", "policy patch must be an object")
        const allowed = new Set<string>(["leaseMs", "maxAttempts", "retryBaseMs", "retryCapMs", "maxRequestsPerWindow", "requestWindowMs", "requestWindows", "maxRequestDepth", "maxTokensPerChain", "maxToolCallsPerChain", "maxCostMicrosPerChain", "webhookFailureThreshold", "webhookReplayCooldownMs", "webhookMaxReplays", "webhookProbeIntervalMs", "webhookProbeMaxIntervalMs", "webhookProbeJitterPercent"])
        const required = new Set(["leaseMs", "maxAttempts", "retryBaseMs", "retryCapMs"])
        const previousPolicy = policyOf(channel)
        const merged: Record<string, unknown> = { ...policyOf(channel) }
        const changed: string[] = []
        for (const [key, value] of Object.entries(patch)) {
          if (!allowed.has(key)) throw new ChannelError("channel/invalid-request", `unknown channel policy field ${key}`)
          if (value === undefined) continue
          if (value === null) {
            if (required.has(key)) throw new ChannelError("channel/invalid-request", `policy.${key} cannot be null`)
            delete merged[key]
          } else {
            merged[key] = value
          }
          changed.push(key)
        }
        const at = now()
        if (changed.length === 0) {
          if (requestId !== undefined) tx.idempotency.put(scope, requestId, JSON.stringify(channel), at)
          return channel
        }
        const nextPolicy = parsePolicy(merged as Partial<ChannelPolicy>)
        const policyJson = JSON.stringify(nextPolicy)
        tx.agentChannels.setPolicy(channel.id, policyJson)
        if (previousPolicy.webhookProbeIntervalMs !== nextPolicy.webhookProbeIntervalMs) {
          const interval = nextPolicy.webhookProbeIntervalMs ?? 0
          for (const subscription of tx.channelWebhooks.listSubscriptions(workspaceId, channel.id)) {
            if (subscription.enabled) continue
            if (interval === 0) {
              if (subscription.nextProbeAt !== undefined || subscription.probeFailures > 0) {
                tx.channelWebhooks.updateSubscriptionProbe(subscription.id, 0, undefined, at)
              }
              continue
            }
            if (subscription.consecutiveFailures > 0) {
              tx.channelWebhooks.updateSubscriptionProbe(subscription.id, subscription.probeFailures, at + interval, at)
            }
          }
        }
        emit(tx, "channel/policy-updated", "channel", channel.id, actor.memberId, at, { channelId: channel.id, changedFields: [...new Set(changed)].sort() })
        const updated: AgentChannelRecord = { ...channel, policyJson }
        if (requestId !== undefined) tx.idempotency.put(scope, requestId, JSON.stringify(updated), at)
        return updated
      })
    },

    setWebhookEnabled(actor, channelId, webhookId, enabled) {
      return db.transaction((tx) => {
        requireAction(actor, "channel.manage")
        const channel = requireChannel(tx, channelId, workspaceId)
        channelOwner(tx, channelId, channel.workspaceId, actor.memberId)
        const existing = tx.channelWebhooks.getSubscription(webhookId)
        if (existing === undefined || existing.workspaceId !== workspaceId || existing.channelId !== channelId) {
          throw new ChannelError("webhook/not-found", `no webhook subscription ${webhookId} in ${channelId}`)
        }
        if (typeof enabled !== "boolean") throw new ChannelError("channel/invalid-request", "webhook enabled must be boolean")
        const cleanManualStop = !enabled && existing.enabled === false && existing.consecutiveFailures === 0 && existing.probeFailures === 0 && existing.nextProbeAt === undefined
        if ((existing.enabled === enabled && enabled) || cleanManualStop) {
          return webhookView(existing)
        }
        const at = now()
        const consecutiveFailures = 0
        const probeFailures = 0
        if (!tx.channelWebhooks.updateSubscriptionHealth(webhookId, enabled, consecutiveFailures, at)) throw new ChannelError("webhook/invalid-state", `webhook subscription ${webhookId} could not change state`)
        if (!tx.channelWebhooks.updateSubscriptionProbe(webhookId, probeFailures, undefined, at)) throw new ChannelError("webhook/invalid-state", `webhook subscription ${webhookId} could not change probe state`)
        const updated: ChannelWebhookRecord = { ...existing, enabled, consecutiveFailures, probeFailures, updatedAt: at }
        delete (updated as { nextProbeAt?: number }).nextProbeAt
        emit(tx, enabled ? "channel/webhook-enabled" : "channel/webhook-disabled", "channel", channelId, actor.memberId, at, {
          channelId, webhookId, enabled, consecutiveFailures, probeFailures, reason: "manual", by: actor.memberId, at,
        })
        return webhookView(updated)
      })
    },

    removeWebhook(actor, channelId, webhookId) {
      return db.transaction((tx) => {
        requireAction(actor, "channel.manage")
        const channel = requireChannel(tx, channelId, workspaceId)
        channelOwner(tx, channelId, channel.workspaceId, actor.memberId)
        const existing = tx.channelWebhooks.getSubscription(webhookId)
        if (existing === undefined || existing.workspaceId !== workspaceId || existing.channelId !== channelId) return false
        tx.channelWebhooks.removeDeliveriesForSubscription(webhookId)
        tx.channelWebhooks.removeAlertsForSubscription(webhookId)
        return tx.channelWebhooks.removeSubscription(workspaceId, channelId, webhookId)
      })
    },

    listWebhookDeliveries(actor, channelId) {
      requireAction(actor, "channel.read")
      return db.read((tx) => {
        requireChannel(tx, channelId, workspaceId)
        participant(tx, channelId, actor.memberId)
        return tx.channelWebhooks.listDeliveries(workspaceId, channelId).map(webhookDeliveryView)
      })
    },

    listWebhookAlerts(actor, channelId, options = {}) {
      requireAction(actor, "channel.read")
      const limit = options.limit ?? WEBHOOK_ALERT_HISTORY_LIMIT
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > WEBHOOK_ALERT_HISTORY_LIMIT) throw new ChannelError("channel/invalid-request", `webhook alert limit must be an integer between 1 and ${String(WEBHOOK_ALERT_HISTORY_LIMIT)}`)
      return db.read((tx) => {
        requireChannel(tx, channelId, workspaceId)
        participant(tx, channelId, actor.memberId)
        return tx.channelWebhooks.listAlerts(workspaceId, channelId, limit).map(webhookAlertView)
      })
    },

    getDispatcherHealth(actor, channelId) {
      requireAction(actor, "channel.manage")
      return db.read((tx) => {
        const channel = requireChannel(tx, channelId, workspaceId)
        const membership = participant(tx, channelId, actor.memberId)
        if (membership.role !== "owner") throw new ChannelError("channel/forbidden", `only a channel owner may inspect dispatcher health for ${channelId}`)
        const observedAt = now()
        const lease = tx.channelWebhooks.getDispatcherLease()
        if (lease === undefined) return { state: "unclaimed", observedAt, remainingMs: 0 }
        const state: ChannelDispatcherHealthView["state"] = lease.leaseExpiresAt === 0 ? "released" : lease.leaseExpiresAt > observedAt ? "active" : "expired"
        return {
          state, observedAt, remainingMs: state === "active" ? lease.leaseExpiresAt - observedAt : 0,
          leaderId: lease.ownerId, fencingToken: lease.fencingToken, leaseExpiresAt: lease.leaseExpiresAt, acquiredAt: lease.acquiredAt, renewedAt: lease.renewedAt,
        }
      })
    },

    acknowledgeWebhookAlert(actor, channelId, alertId) {
      return db.transaction((tx) => {
        requireAction(actor, "channel.manage")
        const channel = requireChannel(tx, channelId, workspaceId)
        channelOwner(tx, channelId, channel.workspaceId, actor.memberId)
        const existing = tx.channelWebhooks.getAlert(alertId)
        if (existing === undefined || existing.workspaceId !== workspaceId || existing.channelId !== channelId) {
          throw new ChannelError("webhook/not-found", `no webhook alert ${alertId} in ${channelId}`)
        }
        if (existing.acknowledgedAt !== undefined) return webhookAlertView(existing)
        const at = now()
        if (!tx.channelWebhooks.acknowledgeAlert(alertId, actor.memberId, at)) return webhookAlertView(tx.channelWebhooks.getAlert(alertId) ?? existing)
        const updated = { ...existing, acknowledgedAt: at, acknowledgedBy: actor.memberId }
        emit(tx, "channel/webhook-alert-acknowledged", "channel", channelId, actor.memberId, at, { channelId, alertId, webhookId: existing.subscriptionId, acknowledgedBy: actor.memberId, acknowledgedAt: at })
        return webhookAlertView(updated)
      })
    },

    replayWebhookDelivery(actor, channelId, deliveryId) {
      return db.transaction((tx) => {
        requireAction(actor, "channel.manage")
        const channel = requireChannel(tx, channelId, workspaceId)
        channelOwner(tx, channelId, channel.workspaceId, actor.memberId)
        const delivery = tx.channelWebhooks.getDelivery(deliveryId)
        if (delivery === undefined || delivery.workspaceId !== workspaceId || delivery.channelId !== channelId) {
          throw new ChannelError("webhook/not-found", `no webhook delivery ${deliveryId} in ${channelId}`)
        }
        const subscription = tx.channelWebhooks.getSubscription(delivery.subscriptionId)
        if (subscription === undefined || !subscription.enabled || subscription.channelId !== channelId || subscription.workspaceId !== workspaceId) {
          throw new ChannelError("webhook/invalid-state", "webhook subscription is unavailable for replay")
        }
        if (delivery.status !== "dead") throw new ChannelError("webhook/invalid-state", `webhook delivery ${deliveryId} is ${delivery.status}, only dead deliveries may be replayed`)
        const replayPolicy = policyOf(channel)
        const maxReplays = replayPolicy.webhookMaxReplays ?? WEBHOOK_MAX_REPLAYS
        const cooldownMs = replayPolicy.webhookReplayCooldownMs ?? WEBHOOK_REPLAY_COOLDOWN_MS
        const priorReplays = delivery.replayCount ?? 0
        if (priorReplays >= maxReplays) {
          throw new ChannelError("webhook/replay-throttled", `webhook delivery ${deliveryId} reached its manual replay limit (${String(maxReplays)}); only a new dead letter may be replayed`)
        }
        const at = now()
        if (delivery.lastReplayedAt !== undefined) {
          const elapsed = at - delivery.lastReplayedAt
          if (elapsed < cooldownMs) {
            const retryAfterMs = cooldownMs - Math.max(0, elapsed)
            throw new ChannelError("webhook/replay-throttled", `webhook delivery ${deliveryId} is cooling down; retry after ${String(retryAfterMs)}ms`)
          }
        }
        const replayCount = priorReplays + 1
        const updated: ChannelWebhookDeliveryRecord = {
          id: delivery.id, workspaceId: delivery.workspaceId, subscriptionId: delivery.subscriptionId, channelId: delivery.channelId,
          eventSeq: delivery.eventSeq, eventType: delivery.eventType, payloadJson: delivery.payloadJson, status: "pending", attemptCount: 0,
          nextAttemptAt: at, replayCount, lastReplayedAt: at, createdAt: delivery.createdAt, updatedAt: at,
        }
        tx.channelWebhooks.updateDelivery(updated)
        emit(tx, "channel/webhook-delivery", "channel", channelId, actor.memberId, at, {
          channelId, deliveryId: updated.id, subscriptionId: updated.subscriptionId, eventType: updated.eventType,
          status: "pending", attemptCount: 0, nextAttemptAt: at, replayCount, lastReplayedAt: at,
        })
        return webhookDeliveryView(updated)
      })
    },

    registerWorker(actor, input = {}) {
      return db.transaction((tx) => {
        const membership = tx.workspaces.getMember(workspaceId, actor.memberId)
        const account = tx.users.get(actor.memberId)
        if (membership === undefined || account === undefined || account.status !== "active") {
          throw new ChannelError("channel/forbidden", `worker ${actor.memberId} is not an active workspace member`)
        }
        const workerIdRaw = input.workerId === undefined ? actor.memberId : input.workerId.trim()
        if (workerIdRaw === "" || workerIdRaw.length > 128) throw new ChannelError("channel/invalid-request", "workerId must be 1..128 characters")
        const runtime = (input.runtime === undefined ? "worker" : input.runtime).trim()
        if (runtime === "" || runtime.length > 64) throw new ChannelError("channel/invalid-request", "runtime must be 1..64 characters")
        const at = now()
        const existing = tx.channelWorkers.get(workspaceId, actor.memberId)
        const record: ChannelWorkerRecord = {
          workspaceId,
          memberId: actor.memberId,
          workerId: workerIdRaw,
          runtime,
          lastHeartbeatAt: at,
          registeredAt: existing?.registeredAt ?? at,
          updatedAt: at,
        }
        tx.channelWorkers.upsert(record)
        return record
      })
    },

    heartbeatWorker(actor, input = {}) {
      return db.transaction((tx) => {
        const membership = tx.workspaces.getMember(workspaceId, actor.memberId)
        const account = tx.users.get(actor.memberId)
        if (membership === undefined || account === undefined || account.status !== "active") {
          throw new ChannelError("channel/forbidden", `worker ${actor.memberId} is not an active workspace member`)
        }
        const existing = tx.channelWorkers.get(workspaceId, actor.memberId)
        if (existing === undefined) throw new ChannelError("channel/not-found", `worker ${actor.memberId} is not registered`)
        const workerIdRaw = input.workerId === undefined ? existing.workerId : input.workerId.trim()
        if (workerIdRaw === "" || workerIdRaw.length > 128) throw new ChannelError("channel/invalid-request", "workerId must be 1..128 characters")
        const runtime = (input.runtime === undefined ? existing.runtime : input.runtime).trim()
        if (runtime === "" || runtime.length > 64) throw new ChannelError("channel/invalid-request", "runtime must be 1..64 characters")
        const at = now()
        const record: ChannelWorkerRecord = {
          ...existing,
          workerId: workerIdRaw,
          runtime,
          lastHeartbeatAt: at,
          updatedAt: at,
        }
        tx.channelWorkers.upsert(record)
        return record
      })
    },

    listWorkers(actor, channelId) {
      requireAction(actor, "channel.read")
      return db.read((tx) => {
        const channel = requireChannel(tx, channelId, workspaceId)
        if (channel === undefined) throw new ChannelError("channel/not-found", `no channel ${channelId}`)
        participant(tx, channelId, actor.memberId)
        const at = now()
        return tx.channelParticipants.list(channelId)
          .filter(entry => entry.role === "worker")
          .map((entry) => {
            const account = tx.users.get(entry.memberId)
            const worker = tx.channelWorkers.get(workspaceId, entry.memberId)
            return {
              memberId: entry.memberId,
              ...(account === undefined ? {} : { name: account.name, kind: account.kind }),
              ...(worker === undefined ? {} : { workerId: worker.workerId, runtime: worker.runtime, lastHeartbeatAt: worker.lastHeartbeatAt }),
              registered: worker !== undefined,
              online: worker !== undefined && at - worker.lastHeartbeatAt <= CHANNEL_WORKER_ONLINE_TTL_MS,
            }
          })
      })
    },

    requestPermission(actor, input) {
      const clientRequestId = requireRequestId(input.requestId)
      if (clientRequestId.length > 300) throw new ChannelError("channel/invalid-request", "permission requestId must be at most 300 characters")
      if (!Number.isSafeInteger(input.leaseVersion) || input.leaseVersion < 1) throw new ChannelError("channel/invalid-request", "leaseVersion must be a positive integer")
      const toolCallId = permissionLabel(input.toolCallId, "toolCallId", 200)
      const toolKind = permissionLabel(input.toolKind, "toolKind", 64)
      const toolTitle = permissionLabel(input.toolTitle, "toolTitle", 300)
      return db.transaction((tx) => {
        requireAction(actor, "channel.post")
        const handoff = tx.channelHandoffs.get(input.handoffId)
        if (handoff === undefined || handoff.workspaceId !== workspaceId) throw new ChannelError("handoff/not-found", `no handoff ${input.handoffId}`)
        if (handoff.assigneeId !== actor.memberId) throw new ChannelError("channel/forbidden", "only the assignee may request runtime permission")
        writableParticipant(tx, handoff.channelId, workspaceId, actor.memberId)
        const at = now()
        const existing = tx.channelApprovals.getByClientRequest(handoff.id, input.leaseVersion, clientRequestId)
        if (existing !== undefined) return effectiveApprovalForWorker(tx, existing, actor.memberId, at)
        if (handoff.status !== "leased" || handoff.leaseVersion !== input.leaseVersion || handoff.leaseExpiresAt === undefined || handoff.leaseExpiresAt <= at) {
          throw new ChannelError("channel/lease-invalid", `handoff ${handoff.id} has no matching live lease for runtime permission`)
        }
        const record: ChannelApprovalRecord = {
          id: `APR-${String(tx.sequences.next("channel_approval"))}`, workspaceId, channelId: handoff.channelId, handoffId: handoff.id, leaseVersion: handoff.leaseVersion,
          clientRequestId, ...(toolCallId === undefined ? {} : { toolCallId }), ...(toolKind === undefined ? {} : { toolKind }), ...(toolTitle === undefined ? {} : { toolTitle }),
          status: "pending", createdAt: at, expiresAt: at + RUNTIME_PERMISSION_TTL_MS,
        }
        tx.channelApprovals.insert(record)
        // Runtime prompt labels/tool arguments are available only to authorized participants via GET/MCP and never broadcast to outbox/webhooks.
        emit(tx, "handoff/approval-requested", "handoff", handoff.id, actor.memberId, at, {
          channelId: handoff.channelId, handoffId: handoff.id, approvalId: record.id, leaseVersion: handoff.leaseVersion, createdAt: at, expiresAt: record.expiresAt,
        })
        return approvalView(record)
      })
    },

    permissionDecision(actor, handoffId, leaseVersion, approvalId) {
      return db.transaction((tx) => {
        requireAction(actor, "channel.post")
        const approval = tx.channelApprovals.get(approvalId)
        if (approval === undefined || approval.workspaceId !== workspaceId || approval.handoffId !== handoffId || approval.leaseVersion !== leaseVersion) {
          throw new ChannelError("approval/not-found", `no permission approval ${approvalId} for handoff ${handoffId} lease ${String(leaseVersion)}`)
        }
        const handoff = tx.channelHandoffs.get(handoffId)
        if (handoff === undefined || handoff.workspaceId !== workspaceId) throw new ChannelError("handoff/not-found", `no handoff ${handoffId}`)
        if (approval.handoffId !== handoff.id || handoff.assigneeId !== actor.memberId) throw new ChannelError("channel/forbidden", "only the assignee may read its runtime permission decision")
        participant(tx, handoff.channelId, actor.memberId)
        return effectiveApprovalForWorker(tx, approval, actor.memberId, now())
      })
    },

    cancelPermission(actor, input) {
      if (!["aborted", "runtime_closed", "timed_out"].includes(input.reason)) throw new ChannelError("channel/invalid-request", "permission cancel reason must be aborted, runtime_closed or timed_out")
      if (!Number.isSafeInteger(input.leaseVersion) || input.leaseVersion < 1) throw new ChannelError("channel/invalid-request", "leaseVersion must be a positive integer")
      return db.transaction((tx) => {
        requireAction(actor, "channel.post")
        const approval = tx.channelApprovals.get(input.approvalId)
        if (approval === undefined || approval.workspaceId !== workspaceId || approval.handoffId !== input.handoffId || approval.leaseVersion !== input.leaseVersion) {
          throw new ChannelError("approval/not-found", `no permission approval ${input.approvalId} for handoff ${input.handoffId} lease ${String(input.leaseVersion)}`)
        }
        const handoff = tx.channelHandoffs.get(input.handoffId)
        if (handoff === undefined || handoff.workspaceId !== workspaceId) throw new ChannelError("handoff/not-found", `no handoff ${input.handoffId}`)
        if (handoff.assigneeId !== actor.memberId) throw new ChannelError("channel/forbidden", "only the assignee may cancel its runtime permission request")
        participant(tx, handoff.channelId, actor.memberId)
        const at = now()
        const current = effectiveApprovalForWorker(tx, approval, actor.memberId, at)
        if (current.status !== "pending" && current.status !== "approved") return current
        // An issued, still-live allow-once may be withdrawn by its own Worker before the ACP answer is committed; owner identity stays recorded.
        const closed: ChannelApprovalRecord = { ...current, status: "canceled", decidedAt: current.status === "approved" ? current.decidedAt : at }
        tx.channelApprovals.replace(closed)
        emit(tx, "handoff/approval-closed", "handoff", closed.handoffId, actor.memberId, at, {
          channelId: closed.channelId, handoffId: closed.handoffId, approvalId: closed.id, leaseVersion: closed.leaseVersion, status: "canceled", reason: input.reason, at,
        })
        return approvalView(closed)
      })
    },

    listApprovals(actor, channelId, options = {}) {
      requireAction(actor, "channel.read")
      const limit = options.limit ?? 100
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw new ChannelError("channel/invalid-request", "approval limit must be an integer between 1 and 200")
      return db.transaction((tx) => {
        const channel = requireChannel(tx, channelId, workspaceId)
        participant(tx, channelId, actor.memberId)
        const at = now()
        return tx.channelApprovals.listByChannel(workspaceId, channelId, limit).map(approval => reconcileApproval(tx, approval, actor.memberId, at))
      })
    },

    decideApproval(actor, channelId, approvalId, decision) {
      if (decision !== "approve" && decision !== "deny") throw new ChannelError("channel/invalid-request", "approval decision must be approve or deny")
      const outcome = db.transaction((tx): { readonly view?: RuntimeApprovalView; readonly failure?: ChannelError } => {
        requireAction(actor, "channel.manage")
        const channel = requireChannel(tx, channelId, workspaceId)
        channelOwner(tx, channelId, channel.workspaceId, actor.memberId)
        if (channel.archivedAt !== undefined) throw new ChannelError("channel/archived", `channel ${channelId} is archived`)
        const approval = tx.channelApprovals.get(approvalId)
        if (approval === undefined || approval.workspaceId !== workspaceId || approval.channelId !== channelId) throw new ChannelError("approval/not-found", `no permission approval ${approvalId} in ${channelId}`)
        const at = now()
        const current = reconcileApproval(tx, approval, actor.memberId, at)
        if (current.status === "pending") {
          const status: ChannelApprovalStatus = decision === "approve" ? "approved" : "denied"
          const decided: ChannelApprovalRecord = { ...current, status, decidedAt: at, decidedBy: actor.memberId }
          tx.channelApprovals.replace(decided)
          emit(tx, "handoff/approval-decided", "handoff", decided.handoffId, actor.memberId, at, { channelId, handoffId: decided.handoffId, approvalId: decided.id, leaseVersion: decided.leaseVersion, decision, status, decidedBy: actor.memberId, decidedAt: at })
          return { view: approvalView(decided) }
        }
        const previous = current.status === "approved" ? "approve" : current.status === "denied" ? "deny" : undefined
        if (previous === decision) return { view: current }
        if (current.status === "expired") return { failure: new ChannelError("approval/expired", `runtime approval ${approvalId} expired before a human decision`) }
        return { failure: new ChannelError("approval/invalid-state", `runtime approval ${approvalId} is already ${current.status}`) }
      })
      if (outcome.failure !== undefined) throw outcome.failure
      return outcome.view as RuntimeApprovalView
    },

    inbox(actor) {
      requireAction(actor, "channel.read")
      return db.read((tx) => {
        const at = now()
        return tx.channelHandoffs.listByAssignee(actor.memberId, ["queued"])
          .filter((handoff) => {
            if (handoff.workspaceId !== workspaceId
              || tx.channelParticipants.get(handoff.channelId, actor.memberId) === undefined
              || (handoff.availableAt !== undefined && handoff.availableAt > at)) return false
            const channel = tx.agentChannels.get(handoff.channelId)
            return channel !== undefined && channel.archivedAt === undefined && channel.pausedAt === undefined
          })
      })
    },

    accept(actor, input) {
      const requestId = requireRequestId(input.requestId)
      return db.transaction((tx) => {
        const scope = `agent-channel.accept:${input.handoffId}:${actor.memberId}`
        const cached = tx.idempotency.get(scope, requestId)
        if (cached !== undefined) return JSON.parse(cached) as ChannelHandoffRecord
        requireAction(actor, "channel.post")
        const handoff = tx.channelHandoffs.get(input.handoffId)
        if (handoff === undefined || handoff.workspaceId !== workspaceId) throw new ChannelError("handoff/not-found", `no handoff ${input.handoffId}`)
        if (handoff.assigneeId !== actor.memberId) throw new ChannelError("channel/forbidden", "only the assignee may accept")
        writableParticipant(tx, handoff.channelId, workspaceId, actor.memberId)
        const channel = requireChannel(tx, handoff.channelId, workspaceId)
        if (channel.pausedAt !== undefined) throw new ChannelError("channel/paused", `channel ${channel.id} is paused by an owner`)
        if (handoff.status !== "queued") throw new ChannelError("handoff/invalid-state", `handoff ${handoff.id} is ${handoff.status}, not queued`)
        const at = now()
        if (handoff.availableAt !== undefined && handoff.availableAt > at) throw new ChannelError("handoff/invalid-state", "handoff is not available yet")
        enforceChainBudget(tx, channel, rootRequestIdOf(handoff))
        const policy = policyOf(channel)
        const updated: ChannelHandoffRecord = {
          ...handoff,
          status: "leased",
          attemptCount: handoff.attemptCount + 1,
          leaseVersion: handoff.leaseVersion + 1,
          leaseExpiresAt: at + policy.leaseMs,
          availableAt: undefined,
          resultMessageId: undefined,
          errorCode: undefined,
          errorMessage: undefined,
          updatedAt: at,
          terminalAt: undefined,
        }
        tx.channelHandoffs.replace(updated)
        tx.idempotency.put(scope, requestId, JSON.stringify(updated), at)
        emit(tx, "handoff/leased", "handoff", updated.id, actor.memberId, at, eventSummary(updated))
        return updated
      })
    },

    heartbeat(actor, handoffId, leaseVersion) {
      return db.transaction((tx) => {
        requireAction(actor, "channel.post")
        const handoff = tx.channelHandoffs.get(handoffId)
        if (handoff === undefined || handoff.workspaceId !== workspaceId) throw new ChannelError("handoff/not-found", `no handoff ${handoffId}`)
        if (handoff.assigneeId !== actor.memberId) throw new ChannelError("channel/forbidden", "only the assignee may renew the lease")
        writableParticipant(tx, handoff.channelId, workspaceId, actor.memberId)
        const channel = requireChannel(tx, handoff.channelId, workspaceId)
        const at = now()
        if (handoff.status !== "leased" || handoff.leaseVersion !== leaseVersion || handoff.leaseExpiresAt === undefined || handoff.leaseExpiresAt <= at) {
          throw new ChannelError("channel/lease-invalid", `handoff ${handoffId} has no matching live lease`)
        }
        const updated: ChannelHandoffRecord = { ...handoff, leaseExpiresAt: at + policyOf(channel).leaseMs, updatedAt: at }
        tx.channelHandoffs.replace(updated)
        return updated
      })
    },

    complete(actor, input) {
      const requestId = requireRequestId(input.requestId)
      const body = requireBody(input.bodyMd, "bodyMd")
      const session = reportedSession(input, actor.memberId)
      return db.transaction((tx) => {
        requireAction(actor, "channel.post")
        const handoff = tx.channelHandoffs.get(input.handoffId)
        if (handoff === undefined || handoff.workspaceId !== workspaceId) throw new ChannelError("handoff/not-found", `no handoff ${input.handoffId}`)
        if (handoff.assigneeId !== actor.memberId) throw new ChannelError("channel/forbidden", "only the assignee may complete a handoff")
        const scope = `agent-channel.complete:${handoff.id}:${actor.memberId}`
        const cached = tx.idempotency.get(scope, requestId)
        if (cached !== undefined) return JSON.parse(cached) as { readonly handoff: ChannelHandoffRecord; readonly message: ChannelMessageRecord }
        writableParticipant(tx, handoff.channelId, workspaceId, actor.memberId)
        const channel = requireChannel(tx, handoff.channelId, workspaceId)
        const at = now()
        if (handoff.status !== "leased" || handoff.leaseVersion !== input.leaseVersion || handoff.leaseExpiresAt === undefined || handoff.leaseExpiresAt <= at) {
          throw new ChannelError("channel/lease-invalid", `handoff ${handoff.id} has no matching live lease`)
        }
        recordAttemptUsage(tx, channel, handoff, input.usage, at, true, emit)
        const message = insertMessage(tx, handoff.channelId, actor.memberId, "result", body, at, handoff.requestMessageId, rootRequestIdOf(handoff))
        const updated: ChannelHandoffRecord = {
          ...handoff,
          status: "completed",
          leaseExpiresAt: undefined,
          availableAt: undefined,
          resultMessageId: message.id,
          errorCode: undefined,
          errorMessage: undefined,
          updatedAt: at,
          terminalAt: at,
        }
        tx.channelHandoffs.replace(updated)
        if (session !== undefined && updated.linkedIssueId !== undefined) {
          tx.sessionLinks.insert({
            workspaceId, issueId: updated.linkedIssueId, sessionId: session.sessionId,
            provider: session.provider, workerId: session.workerId, handoffId: updated.id, createdAt: at,
          })
        }
        const result = { handoff: updated, message }
        tx.idempotency.put(scope, requestId, JSON.stringify(result), at)
        emit(tx, "handoff/completed", "handoff", updated.id, actor.memberId, at, eventSummary(updated, { resultMessageId: message.id }))
        return result
      })
    },

    fail(actor, input) {
      const requestId = requireRequestId(input.requestId)
      const errorCode = requireBody(input.errorCode, "errorCode").trim().slice(0, MAX_ERROR_CODE)
      const session = reportedSession(input, actor.memberId)
      return db.transaction((tx) => {
        requireAction(actor, "channel.post")
        const handoff = tx.channelHandoffs.get(input.handoffId)
        if (handoff === undefined || handoff.workspaceId !== workspaceId) throw new ChannelError("handoff/not-found", `no handoff ${input.handoffId}`)
        if (handoff.assigneeId !== actor.memberId) throw new ChannelError("channel/forbidden", "only the assignee may fail a handoff")
        const scope = `agent-channel.fail:${handoff.id}:${actor.memberId}`
        const cached = tx.idempotency.get(scope, requestId)
        if (cached !== undefined) return JSON.parse(cached) as ChannelHandoffRecord
        writableParticipant(tx, handoff.channelId, workspaceId, actor.memberId)
        const channel = requireChannel(tx, handoff.channelId, workspaceId)
        const at = now()
        if (handoff.status !== "leased" || handoff.leaseVersion !== input.leaseVersion || handoff.leaseExpiresAt === undefined || handoff.leaseExpiresAt <= at) {
          throw new ChannelError("channel/lease-invalid", `handoff ${handoff.id} has no matching live lease`)
        }
        recordAttemptUsage(tx, channel, handoff, input.usage, at, false, emit)
        const retry = input.retryable && handoff.attemptCount < handoff.maxAttempts
        const exhausted = input.retryable && handoff.attemptCount >= handoff.maxAttempts
        const updated: ChannelHandoffRecord = {
          ...handoff,
          status: retry ? "retry_wait" : exhausted ? "dead" : "failed",
          leaseExpiresAt: undefined,
          availableAt: retry ? backoff(policyOf(channel), handoff.attemptCount, at) : undefined,
          errorCode,
          ...(input.errorMessage === undefined ? {} : { errorMessage: input.errorMessage }),
          updatedAt: at,
          terminalAt: retry ? undefined : at,
        }
        tx.channelHandoffs.replace(updated)
        if (session !== undefined && updated.linkedIssueId !== undefined) {
          tx.sessionLinks.insert({
            workspaceId, issueId: updated.linkedIssueId, sessionId: session.sessionId,
            provider: session.provider, workerId: session.workerId, handoffId: updated.id, createdAt: at,
          })
        }
        tx.idempotency.put(scope, requestId, JSON.stringify(updated), at)
        const eventType = retry ? "handoff/retry-scheduled" : updated.status === "dead" ? "handoff/dead" : "handoff/failed"
        emit(tx, eventType, "handoff", updated.id, actor.memberId, at, eventSummary(updated, { errorCode }))
        return updated
      })
    },

    release(actor, input) {
      const requestId = requireRequestId(input.requestId)
      return db.transaction((tx) => {
        requireAction(actor, "channel.post")
        const handoff = tx.channelHandoffs.get(input.handoffId)
        if (handoff === undefined || handoff.workspaceId !== workspaceId) throw new ChannelError("handoff/not-found", `no handoff ${input.handoffId}`)
        if (handoff.assigneeId !== actor.memberId) throw new ChannelError("channel/forbidden", "only the assignee may release a handoff")
        const scope = `agent-channel.release:${handoff.id}:${actor.memberId}`
        const cached = tx.idempotency.get(scope, requestId)
        if (cached !== undefined) return JSON.parse(cached) as ChannelHandoffRecord
        writableParticipant(tx, handoff.channelId, workspaceId, actor.memberId)
        const at = now()
        if (handoff.status !== "leased" || handoff.leaseVersion !== input.leaseVersion) {
          throw new ChannelError("channel/lease-invalid", `handoff ${handoff.id} has no matching lease`)
        }
        const updated: ChannelHandoffRecord = {
          ...handoff,
          status: "queued",
          attemptCount: Math.max(0, handoff.attemptCount - 1),
          leaseExpiresAt: undefined,
          availableAt: undefined,
          resultMessageId: undefined,
          errorCode: undefined,
          errorMessage: undefined,
          updatedAt: at,
          terminalAt: undefined,
        }
        tx.channelHandoffs.replace(updated)
        tx.idempotency.put(scope, requestId, JSON.stringify(updated), at)
        emit(tx, "handoff/queued", "handoff", updated.id, actor.memberId, at, eventSummary(updated, { released: true }))
        return updated
      })
    },

    cancel(actor, input) {
      const requestId = requireRequestId(input.requestId)
      return db.transaction((tx) => {
        requireAction(actor, "channel.read")
        const handoff = tx.channelHandoffs.get(input.handoffId)
        if (handoff === undefined || handoff.workspaceId !== workspaceId) throw new ChannelError("handoff/not-found", `no handoff ${input.handoffId}`)
        requireWritable(tx, handoff.channelId, workspaceId)
        const membership = participant(tx, handoff.channelId, actor.memberId)
        if (handoff.requesterId !== actor.memberId && membership.role !== "owner") throw new ChannelError("channel/forbidden", "only the requester or channel owner may cancel")
        const scope = `agent-channel.cancel:${handoff.id}`
        const cached = tx.idempotency.get(scope, requestId)
        if (cached !== undefined) return JSON.parse(cached) as ChannelHandoffRecord
        if (!["queued", "leased", "retry_wait"].includes(handoff.status)) throw new ChannelError("handoff/invalid-state", `handoff ${handoff.id} is already ${handoff.status}`)
        const at = now()
        const updated: ChannelHandoffRecord = { ...handoff, status: "canceled", leaseExpiresAt: undefined, availableAt: undefined, updatedAt: at, terminalAt: at }
        tx.channelHandoffs.replace(updated)
        tx.idempotency.put(scope, requestId, JSON.stringify(updated), at)
        emit(tx, "handoff/canceled", "handoff", updated.id, actor.memberId, at, eventSummary(updated))
        return updated
      })
    },

    retry(actor, input) {
      const requestId = requireRequestId(input.requestId)
      return db.transaction((tx) => {
        requireAction(actor, "channel.post")
        const previous = tx.channelHandoffs.get(input.handoffId)
        if (previous === undefined || previous.workspaceId !== workspaceId) throw new ChannelError("handoff/not-found", `no handoff ${input.handoffId}`)
        const membership = participant(tx, previous.channelId, actor.memberId)
        if (previous.requesterId !== actor.memberId && membership.role !== "owner") throw new ChannelError("channel/forbidden", "only the requester or channel owner may retry")
        const scope = `agent-channel.retry:${previous.id}:${actor.memberId}`
        const cached = tx.idempotency.get(scope, requestId)
        if (cached !== undefined) return JSON.parse(cached) as { readonly message: ChannelMessageRecord; readonly handoff: ChannelHandoffRecord }
        if (previous.status !== "dead" && previous.status !== "failed") throw new ChannelError("handoff/invalid-state", "only failed or dead handoffs may be retried as a new request")
        writableParticipant(tx, previous.channelId, workspaceId, actor.memberId)
        const channel = requireChannel(tx, previous.channelId, workspaceId)
        if (previous.assigneeId === actor.memberId) throw new ChannelError("channel/invalid-request", "requester and assignee must differ")
        const original = tx.channelMessages.get(previous.requestMessageId)
        if (original === undefined) throw new ChannelError("channel/not-found", "original request message is missing")
        const at = now()
        const created = createHandoff(tx, channel, actor.memberId, previous.assigneeId, requireBody(input.bodyMd ?? original.bodyMd, "bodyMd"), at, previous.maxAttempts, { rootRequestMessageId: rootRequestIdOf(previous), chainDepth: previous.chainDepth ?? 1 })
        tx.idempotency.put(scope, requestId, JSON.stringify(created), at)
        return created
      })
    },

    linkIssue(actor, handoffId, issueId) {
      return db.transaction((tx) => {
        if (!decide({ role: actor.role, action: "issue.write" }).allowed) throw new ChannelError("channel/forbidden", `role ${actor.role} may not link an issue`)
        const handoff = tx.channelHandoffs.get(handoffId)
        if (handoff === undefined || handoff.workspaceId !== workspaceId) throw new ChannelError("handoff/not-found", `no handoff ${handoffId}`)
        requireWritable(tx, handoff.channelId, workspaceId)
        const membership = participant(tx, handoff.channelId, actor.memberId)
        if (handoff.requesterId !== actor.memberId && membership.role !== "owner") throw new ChannelError("channel/forbidden", "only the requester or channel owner may link project work")
        const issue = tx.issues.get(issueId)
        if (issue === undefined || issue.workspaceId !== workspaceId) throw new ChannelError("channel/not-found", `no issue ${issueId}`)
        const updated: ChannelHandoffRecord = { ...handoff, linkedIssueId: issueId, updatedAt: now() }
        tx.channelHandoffs.replace(updated)
        emit(tx, "handoff/reference-linked", "handoff", updated.id, actor.memberId, updated.updatedAt, eventSummary(updated, { linkedIssueId: issueId }))
        return updated
      })
    },

    linkDocument(actor, handoffId, documentId) {
      return db.transaction((tx) => {
        if (!decide({ role: actor.role, action: "document.write" }).allowed) throw new ChannelError("channel/forbidden", `role ${actor.role} may not link a document`)
        const handoff = tx.channelHandoffs.get(handoffId)
        if (handoff === undefined || handoff.workspaceId !== workspaceId) throw new ChannelError("handoff/not-found", `no handoff ${handoffId}`)
        requireWritable(tx, handoff.channelId, workspaceId)
        const membership = participant(tx, handoff.channelId, actor.memberId)
        if (handoff.requesterId !== actor.memberId && membership.role !== "owner") throw new ChannelError("channel/forbidden", "only the requester or channel owner may link project work")
        const document = tx.documents.get(documentId)
        if (document === undefined || document.workspaceId !== workspaceId) throw new ChannelError("channel/not-found", `no document ${documentId}`)
        const updated: ChannelHandoffRecord = { ...handoff, linkedDocumentId: documentId, updatedAt: now() }
        tx.channelHandoffs.replace(updated)
        emit(tx, "handoff/reference-linked", "handoff", updated.id, actor.memberId, updated.updatedAt, eventSummary(updated, { linkedDocumentId: documentId }))
        return updated
      })
    },

    promoteToIssue(actor, input) {
      const requestId = requireRequestId(input.requestId)
      return db.transaction((tx) => {
        const scope = `agent-channel.promote:${input.handoffId}:${actor.memberId}`
        const cached = tx.idempotency.get(scope, requestId)
        if (cached !== undefined) {
          const result = JSON.parse(cached) as { readonly issue: IssueRecord; readonly handoff: ChannelHandoffRecord }
          requireWritable(tx, result.handoff.channelId, workspaceId)
          return result
        }
        if (!decide({ role: actor.role, action: "issue.write" }).allowed) throw new ChannelError("channel/forbidden", `role ${actor.role} may not promote work to an issue`)
        const handoff = tx.channelHandoffs.get(input.handoffId)
        if (handoff === undefined || handoff.workspaceId !== workspaceId) throw new ChannelError("handoff/not-found", `no handoff ${input.handoffId}`)
        requireWritable(tx, handoff.channelId, workspaceId)
        const membership = participant(tx, handoff.channelId, actor.memberId)
        if (handoff.requesterId !== actor.memberId && membership.role !== "owner") throw new ChannelError("channel/forbidden", "only the requester or channel owner may promote work")
        const request = tx.channelMessages.get(handoff.requestMessageId)
        if (request === undefined) throw new ChannelError("channel/not-found", "request message is missing")
        const at = now()
        const derived = request.bodyMd.split("\n")[0]?.trim().slice(0, 120) || "Agent Channel request"
        const issue = createIssue(db, { kind: "member", actorId: actor.memberId, workspaceId }, {
          requestId: `agent-channel-promote:${actor.memberId}:${handoff.id}:${requestId}`,
          title: input.title?.trim() || derived,
          issueType: input.issueType ?? "task",
          ...(input.priority === undefined ? {} : { priority: input.priority }),
          md: request.bodyMd,
        }, { now: () => at })
        const updated: ChannelHandoffRecord = {
          ...handoff,
          linkedIssueId: issue.id,
          updatedAt: at,
        }
        tx.channelHandoffs.replace(updated)
        emit(tx, "handoff/reference-linked", "handoff", updated.id, actor.memberId, at, eventSummary(updated, { linkedIssueId: issue.id }))
        const result = { issue, handoff: updated }
        tx.idempotency.put(scope, requestId, JSON.stringify(result), at)
        return result
      })
    },

    releaseDue(time = now()) {
      return db.transaction((tx) => {
        const released: ChannelHandoffRecord[] = []
        for (const handoff of tx.channelHandoffs.listByStatus("retry_wait")) {
          if (handoff.workspaceId !== workspaceId || handoff.availableAt === undefined || handoff.availableAt > time) continue
          const channel = tx.agentChannels.get(handoff.channelId)
          if (channel?.archivedAt !== undefined || channel?.pausedAt !== undefined) continue
          const updated: ChannelHandoffRecord = { ...handoff, status: "queued", availableAt: undefined, updatedAt: time }
          tx.channelHandoffs.replace(updated)
          emit(tx, "handoff/queued", "handoff", updated.id, updated.requesterId, time, eventSummary(updated, { retry: true }))
          released.push(updated)
        }
        return released
      })
    },

    recoverExpired(time = now()) {
      return db.transaction((tx) => {
        const recovered: ChannelHandoffRecord[] = []
        for (const handoff of tx.channelHandoffs.listByStatus("leased")) {
          if (handoff.workspaceId !== workspaceId || handoff.leaseExpiresAt === undefined || handoff.leaseExpiresAt > time) continue
          const channel = tx.agentChannels.get(handoff.channelId)
          if (channel === undefined) continue
          const retry = handoff.attemptCount < handoff.maxAttempts
          const updated: ChannelHandoffRecord = {
            ...handoff,
            status: retry ? "retry_wait" : "dead",
            leaseExpiresAt: undefined,
            availableAt: retry ? backoff(policyOf(channel), handoff.attemptCount, time) : undefined,
            errorCode: "lease_expired",
            errorMessage: "worker lease expired before completion",
            updatedAt: time,
            terminalAt: retry ? undefined : time,
          }
          tx.channelHandoffs.replace(updated)
          emit(tx, retry ? "handoff/retry-scheduled" : "handoff/dead", "handoff", updated.id, updated.assigneeId, time, eventSummary(updated, { errorCode: "lease_expired" }))
          recovered.push(updated)
        }
        return recovered
      })
    },
  }
}


/**
 * Whether one member may see one channel-scoped event entity. Participation is
 * read on every call and never cached; non-channel entities stay visible.
 * @param db - database handle.
 * @param memberId - authenticated member id.
 * @param entity - event entity kind and id.
 * @returns whether the member participates in the owning channel.
 */
export function channelEntityVisible(db: MatterDb, memberId: string, entity: { readonly kind: string; readonly id: string }): boolean {
  if (entity.kind === "channel") {
    return db.read(tx => tx.channelParticipants.get(entity.id, memberId) !== undefined)
  }
  if (entity.kind === "message") {
    return db.read((tx) => {
      const message = tx.channelMessages.get(entity.id)
      return message !== undefined && tx.channelParticipants.get(message.channelId, memberId) !== undefined
    })
  }
  if (entity.kind === "handoff") {
    return db.read((tx) => {
      const handoff = tx.channelHandoffs.get(entity.id)
      return handoff !== undefined && tx.channelParticipants.get(handoff.channelId, memberId) !== undefined
    })
  }
  return true
}

export { ChannelScheduler, createChannelScheduler, type ChannelSchedulerOptions } from "./maintenance.ts"
export {
  ChannelWebhookDispatcher,
  createChannelWebhookDispatcher,
  signWebhookPayload,
  type ChannelWebhookDispatcherOptions,
  type ChannelWebhookTickResult,
} from "./webhooks.ts"
export {
  WEBHOOK_ALERT_HISTORY_LIMIT,
  WEBHOOK_PROBE_JITTER_PERCENT,
  WEBHOOK_PROBE_MAX_INTERVAL_MS,
  nextWebhookProbeFailureSchedule,
  webhookProbeBackoffPolicy,
  type WebhookProbeBackoffPolicy,
  type WebhookProbeFailureSchedule,
} from "./webhook-probe-policy.ts"
