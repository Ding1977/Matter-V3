/**
 * Runtime-neutral Agent Channel worker loop.
 *
 * The worker is an external client: it only talks through the channel service
 * contract (or a remote RPC facade with the same shape). Runtime adapters such
 * as DSH ACP or OpenCode sessions implement {@link ChannelWorkerRuntime}; Matter
 * never imports those runtimes and never opens their databases.
 *
 * @module @matter/agent-channel-worker
 */

import { randomUUID } from "node:crypto"
import type { ChannelMember, ChannelUsageInput } from "@matter/agent-channel"
import type { ChannelHandoffRecord, ChannelMessageRecord, ChannelWorkerRecord } from "@matter/storage"

type Awaitable<T> = T | Promise<T>

/** Subset of Agent Channel operations needed by a worker host; local or remote async implementations both fit. */
export interface WorkerChannelClient {
  inbox(member: ChannelMember): Awaitable<readonly ChannelHandoffRecord[]>
  accept(member: ChannelMember, input: { readonly requestId: string; readonly handoffId: string }): Awaitable<ChannelHandoffRecord>
  heartbeat(member: ChannelMember, handoffId: string, leaseVersion: number): Awaitable<ChannelHandoffRecord>
  complete(member: ChannelMember, input: { readonly requestId: string; readonly handoffId: string; readonly leaseVersion: number; readonly bodyMd: string; readonly usage?: ChannelUsageInput; readonly sessionId?: string; readonly provider?: string; readonly workerId?: string }): Awaitable<{ readonly handoff: ChannelHandoffRecord; readonly message: ChannelMessageRecord }>
  fail(member: ChannelMember, input: { readonly requestId: string; readonly handoffId: string; readonly leaseVersion: number; readonly errorCode: string; readonly errorMessage?: string; readonly retryable: boolean; readonly usage?: ChannelUsageInput; readonly sessionId?: string; readonly provider?: string; readonly workerId?: string }): Awaitable<ChannelHandoffRecord>
  /** Optional Worker-only release of a lease accepted but never executed; older custom clients may omit it and fall back to lease expiry. */
  release?(member: ChannelMember, input: { readonly requestId: string; readonly handoffId: string; readonly leaseVersion: number }): Awaitable<ChannelHandoffRecord>
  readMessages(member: ChannelMember, channelId: string, options?: { readonly since?: number; readonly limit?: number }): Awaitable<{ readonly messages: readonly ChannelMessageRecord[]; readonly nextSeq: number; readonly cursor: { readonly channelId: string; readonly memberId: string; readonly lastReadSeq: number; readonly lastAckedSeq: number; readonly updatedAt: number } }>
  /** Optional worker presence registration for hosts that support it (remote RPC or local service). */
  registerWorker?(member: ChannelMember, input?: { readonly workerId?: string; readonly runtime?: string }): Awaitable<ChannelWorkerRecord>
  /** Optional worker presence heartbeat; the host marks the worker offline after its TTL. */
  heartbeatWorker?(member: ChannelMember, input?: { readonly workerId?: string; readonly runtime?: string }): Awaitable<ChannelWorkerRecord>
}

/** One execution handled by a runtime adapter inside its dedicated session. */
export interface WorkerTaskContext {
  readonly handoff: ChannelHandoffRecord
  readonly requestMessage: ChannelMessageRecord
  readonly leaseVersion: number
  readonly signal: AbortSignal
  readonly heartbeat: () => Awaitable<ChannelHandoffRecord>
}

/** Result returned by a runtime adapter. Plain strings remain supported for runtimes without usage telemetry. */
export interface WorkerTaskResult {
  readonly output: string
  readonly usage?: ChannelUsageInput
  /** Actual runtime session id opened for this attempt; linked to the handoff's issue when present. */
  readonly sessionId?: string
  /** Runtime provider family (dsh, opencode, ...). */
  readonly provider?: string
}

/** Runtime-specific execution adapter (DSH ACP, OpenCode background session, ...). */
export interface ChannelWorkerRuntime {
  execute(task: WorkerTaskContext): Promise<string | WorkerTaskResult>
}

/** Error that explicitly classifies whether another attempt is safe; adapters may attach usage already incurred. */
export class WorkerTaskError extends Error {
  readonly code: string
  readonly retryable: boolean
  readonly usage?: ChannelUsageInput
  /** Actual runtime session id when a failure happened after a session had opened. */
  sessionId?: string
  /** Runtime provider family for the reported session. */
  provider?: string
  constructor(code: string, message: string, retryable: boolean, usage?: ChannelUsageInput, sessionId?: string, provider?: string) {
    super(message)
    this.name = "WorkerTaskError"
    this.code = code
    this.retryable = retryable
    this.usage = usage
    this.sessionId = sessionId
    this.provider = provider
  }
}

export interface WorkerOptions {
  readonly member: ChannelMember
  readonly client: WorkerChannelClient
  readonly runtime: ChannelWorkerRuntime
  readonly workerId?: string
  /** Reported runtime family for presence (`worker` when omitted). */
  readonly runtimeName?: string
  /** Worker presence heartbeat cadence while the worker loop is running; defaults to 20 seconds. */
  readonly presenceMs?: number
  /** Lease heartbeat cadence while runtime.execute is in flight. */
  readonly heartbeatMs: number
  /** Sleep between empty/aborted polls. */
  readonly pollMs: number
  readonly onError?: (error: unknown) => void
}

function requestIdFor(workerId: string, instanceNonce: string, handoff: ChannelHandoffRecord, phase: string): string {
  return `${workerId}:${handoff.id}:${String(handoff.leaseVersion)}:${phase}:${instanceNonce}`
}

const LEASE_LOST_CODES = new Set([
  "channel/lease-invalid",
  "channel/forbidden",
  "channel/archived",
  "channel/not-found",
  "handoff/not-found",
  "handoff/invalid-state",
  // Host credential loss (revoked PAT / changed scopes) also disqualifies this worker
  // from keeping its lease or executing the task.
  "unauthorized",
  "forbidden",
])

const CREDENTIAL_LOST_CODES = new Set([
  "unauthorized",
  "forbidden",
  "WORKER_TOKEN_MISSING",
  "WORKER_URL_MISSING",
])

const DETERMINISTIC_COMPLETE_CODES = new Set([
  "channel/invalid-request",
  "WORKER_BAD_REQUEST",
  "WORKER_UNKNOWN_OPERATION",
  "HTTP_BAD_REQUEST",
  "HTTP_BODY_TOO_LARGE",
])

const NON_RETRYABLE_COMPLETE_CODES = new Set([
  ...LEASE_LOST_CODES,
  ...CREDENTIAL_LOST_CODES,
  ...DETERMINISTIC_COMPLETE_CODES,
])

function errorCodeOf(error: unknown): string | undefined {
  if (error === null || typeof error !== "object") return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === "string" ? code : undefined
}

function isLeaseLostError(error: unknown): boolean {
  const code = errorCodeOf(error)
  return code !== undefined && LEASE_LOST_CODES.has(code)
}

function errorStatusOf(error: unknown): number | undefined {
  if (error === null || typeof error !== "object") return undefined
  const status = (error as { status?: unknown }).status
  return typeof status === "number" && Number.isFinite(status) ? status : undefined
}

function isDeterministicCompleteError(error: unknown): boolean {
  if (isLeaseLostError(error)) return false
  const code = errorCodeOf(error)
  if (code !== undefined && CREDENTIAL_LOST_CODES.has(code)) return false
  if (code !== undefined && DETERMINISTIC_COMPLETE_CODES.has(code)) return true
  const status = errorStatusOf(error)
  return status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429
}

function completeErrorRetryable(error: unknown): boolean {
  const code = errorCodeOf(error)
  if (code !== undefined && NON_RETRYABLE_COMPLETE_CODES.has(code)) return false
  return !isDeterministicCompleteError(error)
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms)
    function done(): void {
      clearTimeout(timer)
      signal.removeEventListener("abort", done)
      resolve()
    }
    signal.addEventListener("abort", done, { once: true })
  })
}

/** One polling worker bound to a single authenticated Agent member identity. */
export class ChannelWorker {
  private readonly workerId: string
  private readonly instanceNonce: string

  constructor(private readonly options: WorkerOptions) {
    this.workerId = options.workerId ?? options.member.memberId
    // Accept/complete/fail idempotency keys must not be shared across independent worker
    // instances: two hosts running the same member may race the same queued handoff and
    // would otherwise both replay the domain's cached accept result.
    this.instanceNonce = randomUUID()
  }

  private requestIdFor(handoff: ChannelHandoffRecord, phase: string): string {
    return requestIdFor(this.workerId, this.instanceNonce, handoff, phase)
  }

  private async requestOf(handoff: ChannelHandoffRecord): Promise<ChannelMessageRecord | undefined> {
    let since = 0
    for (;;) {
      const page = await this.options.client.readMessages(this.options.member, handoff.channelId, { since, limit: 100 })
      const message = page.messages.find(item => item.id === handoff.requestMessageId)
      if (message !== undefined) return message
      if (page.nextSeq <= since) return undefined
      since = page.nextSeq
    }
  }

  /**
   * Return an accepted but not-yet-executed lease to the queue. Release failures are
   * best-effort: the lease remains valid for recovery when the RPC cannot be delivered.
   */
  private async releaseBeforeExecute(handoff: ChannelHandoffRecord): Promise<void> {
    const { client, member } = this.options
    const release = client.release
    if (release === undefined) return
    try {
      await release.call(client, member, {
        requestId: this.requestIdFor(handoff, "release"),
        handoffId: handoff.id,
        leaseVersion: handoff.leaseVersion,
      })
    } catch (error: unknown) {
      this.options.onError?.(error)
    }
  }

  /**
   * Claim and execute at most one ready handoff.
   * @param signal - cancellation for the runtime execution.
   * @returns whether a handoff was claimed and settled.
   */
  async runOnce(signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return false
    const { client, member, runtime } = this.options
    let candidates: readonly ChannelHandoffRecord[]
    try {
      candidates = await client.inbox(member)
    } catch (error: unknown) {
      if (signal.aborted) return false
      throw error
    }
    if (signal.aborted) return false
    for (const candidate of candidates) {
      if (signal.aborted) return false
      let handoff: ChannelHandoffRecord
      try {
        handoff = await client.accept(member, { requestId: this.requestIdFor(candidate, "accept"), handoffId: candidate.id })
      } catch {
        // Another worker instance won the race, or the item stopped being available.
        continue
      }
      // Accepted but cancelled before execution: hand the unexecuted lease back instead of writing a terminal failure.
      if (signal.aborted) {
        await this.releaseBeforeExecute(handoff)
        return true
      }
      let requestMessage: ChannelMessageRecord | undefined
      try {
        requestMessage = await this.requestOf(handoff)
      } catch (error: unknown) {
        if (signal.aborted) {
          await this.releaseBeforeExecute(handoff)
          return true
        }
        throw error
      }
      if (signal.aborted) {
        await this.releaseBeforeExecute(handoff)
        return true
      }
      if (requestMessage === undefined) {
        try {
          await client.fail(member, {
            requestId: this.requestIdFor(handoff, "fail"), handoffId: handoff.id, leaseVersion: handoff.leaseVersion,
            errorCode: "REQUEST_MESSAGE_MISSING", retryable: false,
          })
        } catch (failError: unknown) {
          this.options.onError?.(failError)
        }
        return true
      }
      const heartbeat = (): Awaitable<ChannelHandoffRecord> => client.heartbeat(member, handoff.id, handoff.leaseVersion)
      // A channel may choose a shorter lease than the worker's configured cadence. Renew at least twice per accepted lease window so a healthy long-running task cannot expire between heartbeats. updatedAt is the server-side accept instant that set leaseExpiresAt.
      const leaseWindowMs = handoff.leaseExpiresAt === undefined ? undefined : handoff.leaseExpiresAt - handoff.updatedAt
      const heartbeatMs = leaseWindowMs !== undefined && Number.isFinite(leaseWindowMs) && leaseWindowMs > 0
        ? Math.max(1, Math.min(this.options.heartbeatMs, Math.floor(leaseWindowMs / 2)))
        : this.options.heartbeatMs
      const runtimeController = new AbortController()
      let leaseLost = false
      let heartbeatInFlight = false
      const forwardAbort = (): void => { if (!runtimeController.signal.aborted) runtimeController.abort(signal.reason) }
      if (signal.aborted) forwardAbort()
      else signal.addEventListener("abort", forwardAbort, { once: true })
      const timer = setInterval(() => {
        if (leaseLost || runtimeController.signal.aborted || heartbeatInFlight) return
        heartbeatInFlight = true
        void Promise.resolve().then(heartbeat).then(
          () => { heartbeatInFlight = false },
          (error: unknown) => {
            heartbeatInFlight = false
            this.options.onError?.(error)
            if (isLeaseLostError(error)) {
              leaseLost = true
              runtimeController.abort(error instanceof Error ? error : new Error(String(error)))
            }
          },
        )
      }, heartbeatMs)
      if (typeof timer.unref === "function") timer.unref()
      try {
        let rawResult: string | WorkerTaskResult
        try {
          rawResult = await runtime.execute({ handoff, requestMessage, leaseVersion: handoff.leaseVersion, signal: runtimeController.signal, heartbeat })
        } catch (error: unknown) {
          // Lease loss or cancellation is not a runtime failure: leave the handoff leased for recovery.
          if (leaseLost || signal.aborted || runtimeController.signal.aborted) return true
          const retryable = error instanceof WorkerTaskError && error.retryable
          const code = error instanceof WorkerTaskError ? error.code : "WORKER_RUNTIME_FAILED"
          const message = error instanceof Error ? error.message : String(error)
          const usage = error instanceof WorkerTaskError ? error.usage : undefined
          const sessionId = error instanceof WorkerTaskError ? error.sessionId : undefined
          const provider = (error instanceof WorkerTaskError ? error.provider : undefined) ?? this.options.runtimeName ?? "worker"
          try {
            await client.fail(member, {
              requestId: this.requestIdFor(handoff, "fail"), handoffId: handoff.id,
              leaseVersion: handoff.leaseVersion, errorCode: code, errorMessage: message.slice(0, 2_000), retryable,
              ...(usage === undefined ? {} : { usage }),
              ...(sessionId === undefined ? {} : { sessionId }),
              provider,
              workerId: this.workerId,
            })
          } catch (failError: unknown) {
            this.options.onError?.(failError)
          }
          return true
        }
        if (leaseLost || signal.aborted || runtimeController.signal.aborted) return true
        const result = typeof rawResult === "string" ? { output: rawResult } : rawResult
        // Settlement is separate from runtime failure classification: a failed complete must
        // never rewrite a successful runtime result as a failed handoff.
        let completeError: unknown
        for (let attempt = 1; attempt <= 3; attempt += 1) {
          if (leaseLost || runtimeController.signal.aborted) break
          try {
            await client.complete(member, {
              requestId: this.requestIdFor(handoff, "complete"), handoffId: handoff.id,
              leaseVersion: handoff.leaseVersion, bodyMd: result.output,
              ...(result.usage === undefined ? {} : { usage: result.usage }),
              ...(result.sessionId === undefined ? {} : { sessionId: result.sessionId }),
              provider: result.provider ?? this.options.runtimeName ?? "worker",
              workerId: this.workerId,
            })
            completeError = undefined
            break
          } catch (error: unknown) {
            completeError = error
            if (attempt === 3 || !completeErrorRetryable(error) || leaseLost || runtimeController.signal.aborted) break
            await sleep(Math.max(1, Math.min(this.options.pollMs, 1_000)), runtimeController.signal)
          }
        }
        if (completeError !== undefined) {
          this.options.onError?.(completeError)
          const completeCode = errorCodeOf(completeError)
          const leaseOrCredentialLost = isLeaseLostError(completeError)
            || (completeCode !== undefined && CREDENTIAL_LOST_CODES.has(completeCode))
          // A deterministic rejection of an otherwise successful result (for example an
          // oversized body or invalid usage) cannot be repaired by retrying complete. If
          // the lease is still ours, settle it terminally as a rejected result so the task
          // is not re-executed forever after the lease expires.
          if (!leaseOrCredentialLost && isDeterministicCompleteError(completeError)
            && !leaseLost && !runtimeController.signal.aborted) {
            let leaseConfirmed = false
            try {
              await client.heartbeat(member, handoff.id, handoff.leaseVersion)
              leaseConfirmed = true
            } catch (confirmError: unknown) {
              this.options.onError?.(confirmError)
              if (isLeaseLostError(confirmError)) leaseLost = true
            }
            if (leaseConfirmed && !leaseLost && !runtimeController.signal.aborted) {
              const detail = completeError instanceof Error ? completeError.message : String(completeError)
              try {
                await client.fail(member, {
                  requestId: this.requestIdFor(handoff, "fail"), handoffId: handoff.id,
                  leaseVersion: handoff.leaseVersion, errorCode: "RESULT_REJECTED",
                  errorMessage: `${completeCode ?? "WORKER_RPC_FAILED"}: ${detail}`.slice(0, 2_000),
                  retryable: false,
                  ...(result.usage === undefined ? {} : { usage: result.usage }),
                  ...(result.sessionId === undefined ? {} : { sessionId: result.sessionId }),
                  provider: result.provider ?? this.options.runtimeName ?? "worker",
                  workerId: this.workerId,
                })
              } catch (failError: unknown) {
                this.options.onError?.(failError)
              }
            }
          }
        }
        return true
      } finally {
        clearInterval(timer)
        signal.removeEventListener("abort", forwardAbort)
      }
    }
    return false
  }

  /**
   * Poll until the signal aborts. Unexpected client/settlement failures are
   * reported and retried after one poll interval; runtime task failures are
   * classified and settled through the channel instead.
   * @param signal - process shutdown signal.
   */
  private presenceInput(): { readonly workerId: string; readonly runtime: string } {
    return { workerId: this.workerId, runtime: this.options.runtimeName ?? "worker" }
  }

  /** Register this worker with its host so channel/member pages can show it online. */
  async announcePresence(): Promise<void> {
    const { client, member } = this.options
    if (client.registerWorker === undefined) return
    await client.registerWorker(member, this.presenceInput())
  }

  /** Refresh this worker's online presence heartbeat, re-registering after a transient startup failure. */
  async heartbeatPresence(): Promise<void> {
    const { client, member } = this.options
    if (client.heartbeatWorker === undefined) return
    try {
      await client.heartbeatWorker(member, this.presenceInput())
    } catch (error: unknown) {
      if (client.registerWorker === undefined) throw error
      await client.registerWorker(member, this.presenceInput())
    }
  }

  async run(signal: AbortSignal): Promise<void> {
    if (signal.aborted) return
    try {
      await this.announcePresence()
    } catch (error: unknown) {
      this.options.onError?.(error)
    }
    if (signal.aborted) return
    const presenceTimer = this.options.client.heartbeatWorker === undefined
      ? undefined
      : setInterval(() => {
        void this.heartbeatPresence().catch((error: unknown) => { this.options.onError?.(error) })
      }, this.options.presenceMs ?? 20_000)
    if (presenceTimer !== undefined && typeof presenceTimer.unref === "function") presenceTimer.unref()
    try {
      while (!signal.aborted) {
        let handled = false
        try {
          handled = await this.runOnce(signal)
        } catch (error: unknown) {
          this.options.onError?.(error)
        }
        if (!handled && !signal.aborted) await sleep(this.options.pollMs, signal)
      }
    } finally {
      if (presenceTimer !== undefined) clearInterval(presenceTimer)
    }
  }
}

export function createChannelWorker(options: WorkerOptions): ChannelWorker {
  return new ChannelWorker(options)
}

export { DshAcpRuntime, type DshAcpRuntimeOptions, type DshPermissionOption, type DshPermissionPrompt, type RuntimePermissionDecision } from "./dsh-acp.ts"

export { OpenCodeAcpRuntime, type OpenCodeAcpRuntimeOptions, type OpenCodePermissionPrompt } from "./opencode-acp.ts"

export { OpenCodeCliRuntime, parseOpenCodeOutput, type OpenCodeCliRuntimeOptions } from "./opencode-cli.ts"

export { ChannelScheduler, createChannelScheduler, type ChannelSchedulerOptions } from "./scheduler.ts"

export {
  RemoteWorkerChannelClient,
  RemoteWorkerRpcError,
  createRemoteWorkerClient,
  redeemWorkerRegistration,
  type RemoteWorkerCallOptions,
  type RemoteWorkerClientOptions,
  type WorkerRegistrationRedeemOptions,
  type WorkerRegistrationResult,
} from "./remote-client.ts"

export {
  readKeychainToken,
  resolveWorkerToken,
  WorkerCredentialError,
  type KeychainReader,
  type KeychainTokenRef,
  type WorkerTokenSource,
} from "./credentials.ts"

export {
  createDaemonWorker,
  parseWorkerDaemonConfig,
  renderLaunchdPlist,
  runWorkerDaemon,
  type LaunchdWorkerSpec,
  type WorkerDaemonConfig,
} from "./daemon.ts"
