/** Remote Worker RPC client for the authenticated Matter `/api/v1/agent-worker` endpoint. */

import type { ChannelMember, ChannelUsageInput, RuntimePermissionCancelInput } from "@matter/agent-channel"
import type { ChannelApprovalRecord, ChannelHandoffRecord, ChannelMessageRecord } from "@matter/storage"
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

  private async rpc<T>(operation: string, body: Record<string, unknown> = {}): Promise<T> {
    const controller = new AbortController()
    const timer = setTimeout(() => { controller.abort() }, this.options.timeoutMs ?? 30_000)
    if (typeof timer.unref === "function") timer.unref()
    let response: Response
    try {
      response = await this.fetchImpl(`${this.baseUrl}/api/v1/agent-worker`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.options.token}` },
        body: JSON.stringify({ operation, ...body }),
        signal: controller.signal,
      })
    } catch (error: unknown) {
      throw new RemoteWorkerRpcError("WORKER_TRANSPORT_FAILED", error instanceof Error ? error.message : String(error))
    } finally {
      clearTimeout(timer)
    }
    let payload: Record<string, unknown>
    try { payload = await response.json() as Record<string, unknown> } catch {
      throw new RemoteWorkerRpcError("WORKER_BAD_RESPONSE", `worker RPC returned non-JSON HTTP ${String(response.status)}`, response.status)
    }
    if (!response.ok || payload["ok"] !== true) {
      const failure = payload["error"] as { code?: unknown; message?: unknown } | undefined
      throw new RemoteWorkerRpcError(typeof failure?.code === "string" ? failure.code : "WORKER_RPC_FAILED", typeof failure?.message === "string" ? failure.message : `worker RPC HTTP ${String(response.status)}`, response.status)
    }
    return payload["result"] as T
  }

  inbox(_member: ChannelMember): Promise<readonly ChannelHandoffRecord[]> {
    return this.rpc<readonly ChannelHandoffRecord[]>("inbox")
  }
  accept(_member: ChannelMember, input: { readonly requestId: string; readonly handoffId: string }): Promise<ChannelHandoffRecord> {
    return this.rpc<ChannelHandoffRecord>("accept", { ...input })
  }
  heartbeat(_member: ChannelMember, handoffId: string, leaseVersion: number): Promise<ChannelHandoffRecord> {
    return this.rpc<ChannelHandoffRecord>("heartbeat", { handoffId, leaseVersion })
  }
  complete(_member: ChannelMember, input: { readonly requestId: string; readonly handoffId: string; readonly leaseVersion: number; readonly bodyMd: string; readonly usage?: ChannelUsageInput; readonly sessionId?: string; readonly provider?: string; readonly workerId?: string }): Promise<{ readonly handoff: ChannelHandoffRecord; readonly message: ChannelMessageRecord }> {
    return this.rpc("complete", { ...input })
  }
  fail(_member: ChannelMember, input: { readonly requestId: string; readonly handoffId: string; readonly leaseVersion: number; readonly errorCode: string; readonly errorMessage?: string; readonly retryable: boolean; readonly usage?: ChannelUsageInput; readonly sessionId?: string; readonly provider?: string; readonly workerId?: string }): Promise<ChannelHandoffRecord> {
    return this.rpc<ChannelHandoffRecord>("fail", { ...input })
  }
  /** Open/reuse a human permission request for the currently leased handoff attempt. */
  requestPermission(input: { readonly requestId: string; readonly handoffId: string; readonly leaseVersion: number; readonly toolCallId?: string; readonly toolKind?: string; readonly toolTitle?: string }): Promise<ChannelApprovalRecord> {
    return this.rpc<ChannelApprovalRecord>("requestPermission", { ...input })
  }
  /** Poll the authoritative status; approved is only usable while that exact lease remains live. */
  permissionDecision(input: { readonly handoffId: string; readonly leaseVersion: number; readonly approvalId: string }): Promise<ChannelApprovalRecord> {
    return this.rpc<ChannelApprovalRecord>("permissionDecision", { ...input })
  }
  /** Withdraw this Worker's own uncommitted request when runtime/task/timer closes the wait. */
  cancelPermission(input: RuntimePermissionCancelInput): Promise<ChannelApprovalRecord> {
    return this.rpc<ChannelApprovalRecord>("cancelPermission", { ...input })
  }
  registerWorker(_member: ChannelMember, input: { readonly workerId?: string; readonly runtime?: string } = {}): Promise<import("@matter/storage").ChannelWorkerRecord> {
    return this.rpc<import("@matter/storage").ChannelWorkerRecord>("registerWorker", { ...input })
  }
  heartbeatWorker(_member: ChannelMember, input: { readonly workerId?: string; readonly runtime?: string } = {}): Promise<import("@matter/storage").ChannelWorkerRecord> {
    return this.rpc<import("@matter/storage").ChannelWorkerRecord>("heartbeatWorker", { ...input })
  }
  async readMessages(member: ChannelMember, channelId: string, options: { readonly since?: number; readonly limit?: number } = {}) {
    const messages = await this.rpc<ChannelMessageRecord[]>("readMessages", {
      channelId, ...(options.since === undefined ? {} : { since: options.since }), ...(options.limit === undefined ? {} : { limit: options.limit }),
    })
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
