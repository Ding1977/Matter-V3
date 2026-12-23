/** Remote Worker RPC client for the authenticated Matter `/api/v1/agent-worker` endpoint. */

import type { ChannelMember, ChannelUsageInput, RuntimePermissionCancelInput } from "@matter/agent-channel"
import type { ChannelApprovalRecord, ChannelHandoffRecord, ChannelMessageRecord, ChannelWorkerRecord } from "@matter/storage"
import type { WorkerChannelClient } from "./index.ts"

export class RemoteWorkerRpcError extends Error {
  constructor(readonly code: string, message: string, readonly status?: number) {
    super(message)
    this.name = "RemoteWorkerRpcError"
  }
}

export interface RemoteWorkerClientOptions {
  /** Matter Host base URL, e.g. `https://mini.local:8443`; no trailing /api path. */
  readonly baseUrl: string
  /** Dedicated worker-host PAT containing `channel.work`; never a model/user token. */
  readonly token: string
  readonly fetch?: typeof globalThis.fetch
  readonly timeoutMs?: number
}

export interface RemoteWorkerCallOptions {
  /** Abort an in-flight request and body read (task cancellation, child exit, permission deadline). */
  readonly signal?: AbortSignal
  /** Per-call budget for the full request including reading the response body. */
  readonly timeoutMs?: number
}

/** Fetch-based implementation of WorkerChannelClient. Every method authenticates per request. */
export class RemoteWorkerChannelClient implements WorkerChannelClient {
  private readonly baseUrl: string
  private readonly fetchImpl: typeof globalThis.fetch
  constructor(private readonly options: RemoteWorkerClientOptions) {
    if (options.token.trim() === "") throw new RemoteWorkerRpcError("WORKER_TOKEN_MISSING", "worker PAT is required")
    if (options.baseUrl.trim() === "") throw new RemoteWorkerRpcError("WORKER_URL_MISSING", "Matter baseUrl is required")
    this.baseUrl = options.baseUrl.replace(/\/+$/, "")
    this.fetchImpl = options.fetch ?? globalThis.fetch
  }

  private async rpc<T>(operation: string, body: Record<string, unknown> = {}, call: RemoteWorkerCallOptions = {}): Promise<T> {
    const controller = new AbortController()
    const timeoutMs = call.timeoutMs ?? this.options.timeoutMs ?? 30_000
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; controller.abort() }, timeoutMs)
    if (typeof timer.unref === "function") timer.unref()
    const external = call.signal
    const forwardAbort = (): void => { if (!controller.signal.aborted) controller.abort(external?.reason) }
    if (external !== undefined) {
      if (external.aborted) forwardAbort()
      else external.addEventListener("abort", forwardAbort, { once: true })
    }
    const abortError = (): RemoteWorkerRpcError => timedOut
      ? new RemoteWorkerRpcError("WORKER_RPC_TIMEOUT", `worker RPC ${operation} timed out after ${String(timeoutMs)}ms`)
      : new RemoteWorkerRpcError("WORKER_RPC_ABORTED", `worker RPC ${operation} was aborted`)
    const raceAbort = <T>(promise: Promise<T>): Promise<T> => new Promise<T>((resolve, reject) => {
      let settled = false
      const cleanup = (): void => { controller.signal.removeEventListener("abort", onAbort) }
      const onAbort = (): void => { if (settled) return; settled = true; cleanup(); reject(abortError()) }
      controller.signal.addEventListener("abort", onAbort, { once: true })
      promise.then(
        value => { if (settled) return; settled = true; cleanup(); resolve(value) },
        error => { if (settled) return; settled = true; cleanup(); reject(error) },
      )
      if (controller.signal.aborted) onAbort()
    })
    try {
      let response: Response
      try {
        response = await raceAbort(this.fetchImpl(`${this.baseUrl}/api/v1/agent-worker`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${this.options.token}` },
          body: JSON.stringify({ operation, ...body }),
          signal: controller.signal,
        }))
      } catch (error: unknown) {
        if (error instanceof RemoteWorkerRpcError) throw error
        if (timedOut || external?.aborted === true) throw abortError()
        throw new RemoteWorkerRpcError("WORKER_TRANSPORT_FAILED", error instanceof Error ? error.message : String(error))
      }
      let payload: Record<string, unknown>
      try {
        // The timer and caller signal cover the body read too; a server may send headers
        // immediately and then keep the JSON body open indefinitely.
        payload = await raceAbort(response.json()) as Record<string, unknown>
      } catch (error: unknown) {
        if (error instanceof RemoteWorkerRpcError) throw error
        if (timedOut || external?.aborted === true) throw abortError()
        throw new RemoteWorkerRpcError("WORKER_BAD_RESPONSE", `worker RPC returned non-JSON HTTP ${String(response.status)}`, response.status)
      }
      if (!response.ok || payload["ok"] !== true) {
        const failure = payload["error"] as { code?: unknown; message?: unknown } | undefined
        throw new RemoteWorkerRpcError(typeof failure?.code === "string" ? failure.code : "WORKER_RPC_FAILED", typeof failure?.message === "string" ? failure.message : `worker RPC HTTP ${String(response.status)}`, response.status)
      }
      return payload["result"] as T
    } finally {
      clearTimeout(timer)
      if (external !== undefined) external.removeEventListener("abort", forwardAbort)
    }
  }

  inbox(_member: ChannelMember, call?: RemoteWorkerCallOptions): Promise<readonly ChannelHandoffRecord[]> {
    return this.rpc<readonly ChannelHandoffRecord[]>("inbox", {}, call)
  }
  accept(_member: ChannelMember, input: { readonly requestId: string; readonly handoffId: string }, call?: RemoteWorkerCallOptions): Promise<ChannelHandoffRecord> {
    return this.rpc<ChannelHandoffRecord>("accept", { ...input }, call)
  }
  heartbeat(_member: ChannelMember, handoffId: string, leaseVersion: number, call?: RemoteWorkerCallOptions): Promise<ChannelHandoffRecord> {
    return this.rpc<ChannelHandoffRecord>("heartbeat", { handoffId, leaseVersion }, call)
  }
  complete(_member: ChannelMember, input: { readonly requestId: string; readonly handoffId: string; readonly leaseVersion: number; readonly bodyMd: string; readonly usage?: ChannelUsageInput; readonly sessionId?: string; readonly provider?: string; readonly workerId?: string }, call?: RemoteWorkerCallOptions): Promise<{ readonly handoff: ChannelHandoffRecord; readonly message: ChannelMessageRecord }> {
    return this.rpc("complete", { ...input }, call)
  }
  fail(_member: ChannelMember, input: { readonly requestId: string; readonly handoffId: string; readonly leaseVersion: number; readonly errorCode: string; readonly errorMessage?: string; readonly retryable: boolean; readonly usage?: ChannelUsageInput; readonly sessionId?: string; readonly provider?: string; readonly workerId?: string }, call?: RemoteWorkerCallOptions): Promise<ChannelHandoffRecord> {
    return this.rpc<ChannelHandoffRecord>("fail", { ...input }, call)
  }
  /** Return an accepted but unexecuted lease to the queue without consuming an attempt. */
  release(_member: ChannelMember, input: { readonly requestId: string; readonly handoffId: string; readonly leaseVersion: number }, call?: RemoteWorkerCallOptions): Promise<ChannelHandoffRecord> {
    return this.rpc<ChannelHandoffRecord>("release", { ...input }, call)
  }
  /** Open/reuse a human permission request for the currently leased handoff attempt. */
  requestPermission(input: { readonly requestId: string; readonly handoffId: string; readonly leaseVersion: number; readonly toolCallId?: string; readonly toolKind?: string; readonly toolTitle?: string }, call?: RemoteWorkerCallOptions): Promise<ChannelApprovalRecord> {
    return this.rpc<ChannelApprovalRecord>("requestPermission", { ...input }, call)
  }
  /** Poll the authoritative status; approved is only usable while that exact lease remains live. */
  permissionDecision(input: { readonly handoffId: string; readonly leaseVersion: number; readonly approvalId: string }, call?: RemoteWorkerCallOptions): Promise<ChannelApprovalRecord> {
    return this.rpc<ChannelApprovalRecord>("permissionDecision", { ...input }, call)
  }
  /** Withdraw this Worker's own uncommitted request when runtime/task/timer closes the wait. */
  cancelPermission(input: RuntimePermissionCancelInput, call?: RemoteWorkerCallOptions): Promise<ChannelApprovalRecord> {
    return this.rpc<ChannelApprovalRecord>("cancelPermission", { ...input }, call)
  }
  registerWorker(_member: ChannelMember, input: { readonly workerId?: string; readonly runtime?: string } = {}, call?: RemoteWorkerCallOptions): Promise<ChannelWorkerRecord> {
    return this.rpc<ChannelWorkerRecord>("registerWorker", { ...input }, call)
  }
  heartbeatWorker(_member: ChannelMember, input: { readonly workerId?: string; readonly runtime?: string } = {}, call?: RemoteWorkerCallOptions): Promise<ChannelWorkerRecord> {
    return this.rpc<ChannelWorkerRecord>("heartbeatWorker", { ...input }, call)
  }
  async readMessages(member: ChannelMember, channelId: string, options: { readonly since?: number; readonly limit?: number } = {}, call?: RemoteWorkerCallOptions) {
    const messages = await this.rpc<ChannelMessageRecord[]>("readMessages", {
      channelId, ...(options.since === undefined ? {} : { since: options.since }), ...(options.limit === undefined ? {} : { limit: options.limit }),
    }, call)
    const last = messages.at(-1)?.seq ?? options.since ?? 0
    return { messages, nextSeq: last, cursor: { channelId, memberId: member.memberId, lastReadSeq: last, lastAckedSeq: 0, updatedAt: Date.now() } }
  }
}

/** Redeem a one-time Agent registration code into a member token and channel participation. */
export interface WorkerRegistrationRedeemOptions {
  readonly baseUrl: string
  readonly code: string
  readonly name: string
  readonly email?: string
  readonly workerId?: string
  readonly runtime?: string
  readonly fetch?: typeof globalThis.fetch
  readonly timeoutMs?: number
}

export interface WorkerRegistrationResult {
  readonly member: {
    readonly workspaceId: string
    readonly userId: string
    readonly email: string
    readonly name: string
    readonly role: string
    readonly kind: string
    readonly status: string
  }
  readonly token: { readonly tokenId: string; readonly token: string; readonly expiresAt?: number }
  readonly channelId: string
  readonly channelRole: string
}

export async function redeemWorkerRegistration(options: WorkerRegistrationRedeemOptions): Promise<WorkerRegistrationResult> {
  if (options.code.trim() === "") throw new RemoteWorkerRpcError("REGISTRATION_CODE_MISSING", "registration code is required")
  const baseUrl = options.baseUrl.replace(/\/+$/, "")
  const fetchImpl = options.fetch ?? globalThis.fetch
  const controller = new AbortController()
  const timer = setTimeout(() => { controller.abort() }, options.timeoutMs ?? 30_000)
  if (typeof timer.unref === "function") timer.unref()
  try {
    let response: Response
    try {
      response = await fetchImpl(`${baseUrl}/api/v1/agent-register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code: options.code, name: options.name,
          ...(options.email === undefined ? {} : { email: options.email }),
          ...(options.workerId === undefined ? {} : { workerId: options.workerId }),
          ...(options.runtime === undefined ? {} : { runtime: options.runtime }),
        }),
        signal: controller.signal,
      })
    } catch (error: unknown) {
      throw new RemoteWorkerRpcError("WORKER_TRANSPORT_FAILED", error instanceof Error ? error.message : String(error))
    }
    let payload: Record<string, unknown>
    try { payload = await response.json() as Record<string, unknown> } catch {
      throw new RemoteWorkerRpcError("WORKER_BAD_RESPONSE", `agent registration returned non-JSON HTTP ${String(response.status)}`, response.status)
    }
    if (!response.ok || payload["ok"] !== true) {
      const failure = payload["error"] as { code?: unknown; message?: unknown } | undefined
      throw new RemoteWorkerRpcError(
        typeof failure?.code === "string" ? failure.code : "AGENT_REGISTRATION_FAILED",
        typeof failure?.message === "string" ? failure.message : `agent registration HTTP ${String(response.status)}`,
        response.status,
      )
    }
    return payload["result"] as WorkerRegistrationResult
  } finally {
    clearTimeout(timer)
  }
}

export function createRemoteWorkerClient(options: RemoteWorkerClientOptions): RemoteWorkerChannelClient {
  return new RemoteWorkerChannelClient(options)
}
