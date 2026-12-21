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

import type { ChannelMember, ChannelUsageInput } from "@matter/agent-channel"
import type { ChannelHandoffRecord, ChannelMessageRecord } from "@matter/storage"

type Awaitable<T> = T | Promise<T>

/** Subset of Agent Channel operations needed by a worker host; local or remote async implementations both fit. */
export interface WorkerChannelClient {
  inbox(member: ChannelMember): Awaitable<readonly ChannelHandoffRecord[]>
  accept(member: ChannelMember, input: { readonly requestId: string; readonly handoffId: string }): Awaitable<ChannelHandoffRecord>
  heartbeat(member: ChannelMember, handoffId: string, leaseVersion: number): Awaitable<ChannelHandoffRecord>
  complete(member: ChannelMember, input: { readonly requestId: string; readonly handoffId: string; readonly leaseVersion: number; readonly bodyMd: string; readonly usage?: ChannelUsageInput }): Awaitable<{ readonly handoff: ChannelHandoffRecord; readonly message: ChannelMessageRecord }>
  fail(member: ChannelMember, input: { readonly requestId: string; readonly handoffId: string; readonly leaseVersion: number; readonly errorCode: string; readonly errorMessage?: string; readonly retryable: boolean; readonly usage?: ChannelUsageInput }): Awaitable<ChannelHandoffRecord>
  readMessages(member: ChannelMember, channelId: string, options?: { readonly since?: number; readonly limit?: number }): Awaitable<{ readonly messages: readonly ChannelMessageRecord[]; readonly nextSeq: number; readonly cursor: { readonly channelId: string; readonly memberId: string; readonly lastReadSeq: number; readonly lastAckedSeq: number; readonly updatedAt: number } }>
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
  constructor(code: string, message: string, retryable: boolean, usage?: ChannelUsageInput) {
    super(message)
    this.name = "WorkerTaskError"
    this.code = code
    this.retryable = retryable
    this.usage = usage
  }
}

export interface WorkerOptions {
  readonly member: ChannelMember
  readonly client: WorkerChannelClient
  readonly runtime: ChannelWorkerRuntime
  readonly workerId?: string
  /** Lease heartbeat cadence while runtime.execute is in flight. */
  readonly heartbeatMs: number
  /** Sleep between empty/aborted polls. */
  readonly pollMs: number
  readonly onError?: (error: unknown) => void
}

function requestIdFor(workerId: string, handoff: ChannelHandoffRecord, phase: string): string {
  return `${workerId}:${handoff.id}:${String(handoff.leaseVersion)}:${phase}`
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

  constructor(private readonly options: WorkerOptions) {
    this.workerId = options.workerId ?? options.member.memberId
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
   * Claim and execute at most one ready handoff.
   * @param signal - cancellation for the runtime execution.
   * @returns whether a handoff was claimed and settled.
   */
  async runOnce(signal: AbortSignal): Promise<boolean> {
    const { client, member, runtime } = this.options
    for (const candidate of await client.inbox(member)) {
      let handoff: ChannelHandoffRecord
      try {
        handoff = await client.accept(member, { requestId: requestIdFor(this.workerId, candidate, "accept"), handoffId: candidate.id })
      } catch {
        // Another worker instance won the race, or the item stopped being available.
        continue
      }
      const requestMessage = await this.requestOf(handoff)
      if (requestMessage === undefined) {
        await client.fail(member, {
          requestId: requestIdFor(this.workerId, handoff, "fail"), handoffId: handoff.id, leaseVersion: handoff.leaseVersion,
          errorCode: "REQUEST_MESSAGE_MISSING", retryable: false,
        })
        return true
      }
      const heartbeat = (): Awaitable<ChannelHandoffRecord> => client.heartbeat(member, handoff.id, handoff.leaseVersion)
      // A channel may choose a shorter lease than the worker's configured cadence. Renew at least twice per accepted lease window so a healthy long-running task cannot expire between heartbeats. updatedAt is the server-side accept instant that set leaseExpiresAt.
      const leaseWindowMs = handoff.leaseExpiresAt === undefined ? undefined : handoff.leaseExpiresAt - handoff.updatedAt
      const heartbeatMs = leaseWindowMs !== undefined && Number.isFinite(leaseWindowMs) && leaseWindowMs > 0
        ? Math.max(1, Math.min(this.options.heartbeatMs, Math.floor(leaseWindowMs / 2)))
        : this.options.heartbeatMs
      const timer = setInterval(() => {
        void Promise.resolve(heartbeat()).catch(() => {})
      }, heartbeatMs)
      if (typeof timer.unref === "function") timer.unref()
      try {
        const rawResult = await runtime.execute({ handoff, requestMessage, leaseVersion: handoff.leaseVersion, signal, heartbeat })
        const result = typeof rawResult === "string" ? { output: rawResult } : rawResult
        await client.complete(member, {
          requestId: requestIdFor(this.workerId, handoff, "complete"), handoffId: handoff.id,
          leaseVersion: handoff.leaseVersion, bodyMd: result.output,
          ...(result.usage === undefined ? {} : { usage: result.usage }),
        })
      } catch (error: unknown) {
        const retryable = error instanceof WorkerTaskError && error.retryable
        const code = error instanceof WorkerTaskError ? error.code : "WORKER_RUNTIME_FAILED"
        const message = error instanceof Error ? error.message : String(error)
        const usage = error instanceof WorkerTaskError ? error.usage : undefined
        await client.fail(member, {
          requestId: requestIdFor(this.workerId, handoff, "fail"), handoffId: handoff.id,
          leaseVersion: handoff.leaseVersion, errorCode: code, errorMessage: message.slice(0, 2_000), retryable,
          ...(usage === undefined ? {} : { usage }),
        })
      } finally {
        clearInterval(timer)
      }
      return true
    }
    return false
  }

  /**
   * Poll until the signal aborts. Unexpected client/settlement failures are
   * reported and retried after one poll interval; runtime task failures are
   * classified and settled through the channel instead.
   * @param signal - process shutdown signal.
   */
  async run(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      let handled = false
      try {
        handled = await this.runOnce(signal)
      } catch (error: unknown) {
        this.options.onError?.(error)
      }
      if (!handled && !signal.aborted) await sleep(this.options.pollMs, signal)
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

export { RemoteWorkerChannelClient, RemoteWorkerRpcError, createRemoteWorkerClient, type RemoteWorkerClientOptions } from "./remote-client.ts"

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
