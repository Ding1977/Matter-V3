/** Long-running worker daemon configuration and launchd plist rendering. */

import { RUNTIME_PERMISSION_TTL_MS, type ChannelMember, type RuntimePermissionCancelReason } from "@matter/agent-channel"
import { resolveWorkerToken, type KeychainReader, type WorkerTokenSource } from "./credentials.ts"
import { ChannelWorker, type ChannelWorkerRuntime, type WorkerOptions, type WorkerTaskContext } from "./index.ts"
import { RemoteWorkerChannelClient, RemoteWorkerRpcError } from "./remote-client.ts"
import type { AcpPermissionPrompt } from "./acp-runtime.ts"
import { DshAcpRuntime, type RuntimePermissionDecision } from "./dsh-acp.ts"
import { OpenCodeAcpRuntime } from "./opencode-acp.ts"
import { OpenCodeCliRuntime } from "./opencode-cli.ts"

export interface WorkerDaemonConfig {
  readonly member: ChannelMember
  readonly baseUrl: string
  readonly token: WorkerTokenSource
  readonly runtime:
    | { readonly kind: "dsh"; readonly command: string; readonly cwd: string; readonly profile?: string; readonly timeoutMs?: number; readonly startupTimeoutMs?: number; readonly permission?: "deny" | "allow-once" | "ask"; readonly permissionTimeoutMs?: number; readonly permissionPollMs?: number }
    | { readonly kind: "opencode"; readonly command: string; readonly cwd: string; readonly transport?: "cli"; readonly sessionId: string; readonly timeoutMs?: number; readonly model?: string; readonly agent?: string; readonly autoApprove?: boolean }
    | { readonly kind: "opencode"; readonly command: string; readonly cwd: string; readonly transport: "acp"; readonly timeoutMs?: number; readonly startupTimeoutMs?: number; readonly permission?: "deny" | "ask"; readonly permissionTimeoutMs?: number; readonly permissionPollMs?: number }
  readonly workerId?: string
  readonly heartbeatMs?: number
  readonly pollMs?: number
  readonly onError?: (error: unknown) => void
}

const text = (value: unknown): value is string => typeof value === "string" && value.trim() !== ""

/** Parse and validate a JSON daemon configuration file (secrets are references, not literals). */
export function parseWorkerDaemonConfig(raw: unknown): WorkerDaemonConfig {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new Error("worker config must be a JSON object")
  const r = raw as Record<string, unknown>
  const member = r["member"] as Record<string, unknown> | undefined
  if (member === undefined || !text(member["memberId"]) || !["owner", "admin", "member", "viewer"].includes(String(member["role"]))) throw new Error("worker config member needs memberId and role")
  if (!text(r["baseUrl"]) || !/^https?:\/\//.test(r["baseUrl"])) throw new Error("worker config baseUrl must be http(s) URL")
  const tokenRaw = r["token"] as Record<string, unknown> | undefined
  const token: WorkerTokenSource = {
    ...(text(tokenRaw?.["envVar"]) ? { envVar: tokenRaw?.["envVar"] as string } : {}),
    ...(tokenRaw?.["keychain"] !== undefined ? { keychain: tokenRaw?.["keychain"] as { service: string; account: string } } : {}),
  }
  if (token.envVar === undefined && token.keychain === undefined) throw new Error("worker config token needs envVar or keychain; literal PATs are not accepted")
  if ("pat" in r || "tokenSecret" in r) throw new Error("worker config must not contain a literal PAT")
  const rt = r["runtime"] as Record<string, unknown> | undefined
  if (rt === undefined || (rt["kind"] !== "dsh" && rt["kind"] !== "opencode") || !text(rt["command"]) || !text(rt["cwd"])) throw new Error("worker config runtime needs kind, command and cwd")
  if (rt["kind"] === "opencode") {
    const transport = rt["transport"] ?? "cli"
    if (transport !== "cli" && transport !== "acp") throw new Error("opencode transport must be cli or acp")
    if (transport === "cli") {
      if (!text(rt["sessionId"])) throw new Error("opencode runtime needs dedicated sessionId")
      if (rt["permission"] !== undefined || rt["permissionTimeoutMs"] !== undefined || rt["permissionPollMs"] !== undefined) throw new Error("opencode cli transport has no human permission bridge; use transport acp with permission ask")
    } else {
      if (rt["permission"] !== undefined && !["deny", "ask"].includes(String(rt["permission"]))) throw new Error("opencode ACP permission must be deny or ask")
      if (rt["autoApprove"] === true) throw new Error("opencode ACP does not allow autoApprove; use permission deny or ask")
      if (rt["sessionId"] !== undefined || rt["model"] !== undefined || rt["agent"] !== undefined || rt["autoApprove"] !== undefined) throw new Error("opencode ACP transport does not accept CLI sessionId, model, agent or autoApprove fields")
    }
  }
  const permissionRuntime = rt["kind"] === "dsh" ? "dsh" : rt["kind"] === "opencode" && (rt["transport"] ?? "cli") === "acp" ? "opencode acp" : undefined
  if (permissionRuntime !== undefined) {
    if (rt["kind"] === "dsh" && rt["permission"] !== undefined && !["deny", "allow-once", "ask"].includes(String(rt["permission"]))) throw new Error("dsh permission must be deny, allow-once or ask")
    for (const field of ["timeoutMs", "startupTimeoutMs", "permissionTimeoutMs", "permissionPollMs"] as const) {
      const value = rt[field]
      if (value !== undefined && (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0)) throw new Error(`${permissionRuntime} ${field} must be a positive integer`)
    }
    if (typeof rt["permissionTimeoutMs"] === "number" && rt["permissionTimeoutMs"] > RUNTIME_PERMISSION_TTL_MS) throw new Error(`${permissionRuntime} permissionTimeoutMs must not exceed the Host approval lifetime ${String(RUNTIME_PERMISSION_TTL_MS)}ms`)
    if (typeof rt["permissionPollMs"] === "number" && rt["permissionPollMs"] > RUNTIME_PERMISSION_TTL_MS) throw new Error(`${permissionRuntime} permissionPollMs must not exceed the Host approval lifetime`)
  }
  if ((token.keychain as { service?: unknown; account?: unknown } | undefined) !== undefined) {
    const k = token.keychain as { service?: unknown; account?: unknown }
    if (!text(k.service) || !text(k.account)) throw new Error("token keychain needs service and account")
  }
  return {
    member: { memberId: member["memberId"] as string, role: member["role"] as ChannelMember["role"] },
    baseUrl: r["baseUrl"] as string,
    token,
    runtime: rt["kind"] === "dsh"
      ? {
          kind: "dsh" as const, command: rt["command"] as string, cwd: rt["cwd"] as string,
          ...(text(rt["profile"]) ? { profile: rt["profile"] as string } : {}),
          ...(rt["timeoutMs"] === undefined ? {} : { timeoutMs: rt["timeoutMs"] as number }),
          ...(rt["startupTimeoutMs"] === undefined ? {} : { startupTimeoutMs: rt["startupTimeoutMs"] as number }),
          ...(rt["permission"] === undefined ? {} : { permission: rt["permission"] as "deny" | "allow-once" | "ask" }),
          ...(rt["permissionTimeoutMs"] === undefined ? {} : { permissionTimeoutMs: rt["permissionTimeoutMs"] as number }),
          ...(rt["permissionPollMs"] === undefined ? {} : { permissionPollMs: rt["permissionPollMs"] as number }),
        }
      : (rt["transport"] ?? "cli") === "acp"
        ? {
            kind: "opencode" as const, transport: "acp" as const, command: rt["command"] as string, cwd: rt["cwd"] as string,
            ...(rt["timeoutMs"] === undefined ? {} : { timeoutMs: rt["timeoutMs"] as number }),
            ...(rt["startupTimeoutMs"] === undefined ? {} : { startupTimeoutMs: rt["startupTimeoutMs"] as number }),
            ...(rt["permission"] === undefined ? {} : { permission: rt["permission"] as "deny" | "ask" }),
            ...(rt["permissionTimeoutMs"] === undefined ? {} : { permissionTimeoutMs: rt["permissionTimeoutMs"] as number }),
            ...(rt["permissionPollMs"] === undefined ? {} : { permissionPollMs: rt["permissionPollMs"] as number }),
          }
        : {
            kind: "opencode" as const, command: rt["command"] as string, cwd: rt["cwd"] as string, sessionId: rt["sessionId"] as string,
            ...(rt["timeoutMs"] === undefined ? {} : { timeoutMs: rt["timeoutMs"] as number }),
            ...(text(rt["model"]) ? { model: rt["model"] as string } : {}),
            ...(text(rt["agent"]) ? { agent: rt["agent"] as string } : {}),
            ...(typeof rt["autoApprove"] === "boolean" ? { autoApprove: rt["autoApprove"] } : {}),
          },
    ...(text(r["workerId"]) ? { workerId: r["workerId"] as string } : {}),
    ...(typeof r["heartbeatMs"] === "number" ? { heartbeatMs: r["heartbeatMs"] } : {}),
    ...(typeof r["pollMs"] === "number" ? { pollMs: r["pollMs"] } : {}),
  }
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise(resolve => {
    const timer = setTimeout(done, ms)
    function done(): void { clearTimeout(timer); signal.removeEventListener("abort", done); resolve() }
    signal.addEventListener("abort", done, { once: true })
  })
}

function boundedCall<T>(promise: Promise<T>, timeoutMs: number, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted === true) {
    promise.catch(() => {})
    return Promise.reject(new RemoteWorkerRpcError("WORKER_RPC_ABORTED", "worker RPC was aborted"))
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const finish = (callback: () => void): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener("abort", onAbort)
      callback()
    }
    const onAbort = (): void => { finish(() => reject(new RemoteWorkerRpcError("WORKER_RPC_ABORTED", "worker RPC was aborted"))) }
    const timer = setTimeout(() => {
      finish(() => reject(new RemoteWorkerRpcError("WORKER_RPC_TIMEOUT", `worker RPC timed out after ${String(timeoutMs)}ms`)))
    }, Math.max(1, timeoutMs))
    signal?.addEventListener("abort", onAbort, { once: true })
    promise.then(
      value => finish(() => resolve(value)),
      error => finish(() => reject(error)),
    )
    if (signal?.aborted === true) onAbort()
  })
}

async function withdrawHumanPermission(client: RemoteWorkerChannelClient, handoffId: string, leaseVersion: number, approvalId: string, reason: RuntimePermissionCancelReason, signal: AbortSignal, timeoutMs: number): Promise<void> {
  try {
    await boundedCall(client.cancelPermission({ handoffId, leaseVersion, approvalId, reason }, {
      timeoutMs,
      ...(signal.aborted ? {} : { signal }),
    }), timeoutMs, signal.aborted ? undefined : signal)
  } catch { /* Local fail-closed outcome stands; Host expiry/lease reconciliation remains authoritative. */ }
}

function resolvedPermission(status: string): RuntimePermissionDecision | undefined {
  return status === "approved" ? "approved" : status === "denied" ? "denied" : status === "expired" ? "expired" : status === "canceled" ? "canceled" : undefined
}

type ApprovalRecord = Awaited<ReturnType<RemoteWorkerChannelClient["requestPermission"]>>

const APPROVAL_STATUSES = new Set(["pending", "approved", "denied", "expired", "canceled"])

function isApprovalRecord(value: unknown, handoffId: string, leaseVersion: number, approvalId?: string): value is ApprovalRecord {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  const id = record["id"]
  if (typeof id !== "string" || id.trim() === "") return false
  if (approvalId !== undefined && id !== approvalId) return false
  const status = record["status"]
  if (typeof status !== "string" || !APPROVAL_STATUSES.has(status)) return false
  if (typeof record["expiresAt"] !== "number" || !Number.isFinite(record["expiresAt"])) return false
  if (record["handoffId"] !== handoffId || record["leaseVersion"] !== leaseVersion) return false
  return true
}

/**
 * Bridge an ACP permission prompt to the Matter Host approval inbox. Transport failures retry with the same
 * request id until the bounded deadline; any timeout, abort, lease loss or malformed response fails closed.
 */
export async function askHumanPermission(client: RemoteWorkerChannelClient, task: WorkerTaskContext, prompt: AcpPermissionPrompt, signal: AbortSignal, timeoutMs: number, pollMs: number, onError?: (error: unknown) => void): Promise<RuntimePermissionDecision> {
  const boundedTimeout = Math.min(Number.isSafeInteger(timeoutMs) && timeoutMs > 0 ? timeoutMs : RUNTIME_PERMISSION_TTL_MS, RUNTIME_PERMISSION_TTL_MS)
  const boundedPoll = Number.isSafeInteger(pollMs) && pollMs > 0 ? Math.min(pollMs, boundedTimeout) : 250
  const deadline = Date.now() + boundedTimeout
  const remainingMs = (): number => Math.max(1, deadline - Date.now())
  const cancelTimeoutMs = Math.min(1_000, Math.max(250, boundedTimeout))
  const reconcileTimeoutMs = Math.min(500, Math.max(200, boundedTimeout))
  const permissionInput = {
    requestId: prompt.requestId, handoffId: task.handoff.id, leaseVersion: task.leaseVersion,
    ...(prompt.toolCallId === undefined ? {} : { toolCallId: prompt.toolCallId }),
    ...(prompt.toolKind === undefined ? {} : { toolKind: prompt.toolKind }),
    ...(prompt.toolTitle === undefined ? {} : { toolTitle: prompt.toolTitle }),
  }
  let requestPermissionSent = false
  let approvalId: string | undefined
  while (!signal.aborted && Date.now() < deadline) {
    let record: ApprovalRecord | undefined
    try {
      if (approvalId === undefined) {
        requestPermissionSent = true
        const budget = remainingMs()
        const requested: unknown = await boundedCall(client.requestPermission(permissionInput, { signal, timeoutMs: budget }), budget, signal)
        if (isApprovalRecord(requested, task.handoff.id, task.leaseVersion)) {
          approvalId = requested.id
          record = requested
        } else {
          onError?.(new RemoteWorkerRpcError("WORKER_BAD_APPROVAL_RESPONSE", "requestPermission returned a malformed approval record"))
        }
      } else {
        const budget = remainingMs()
        const polled: unknown = await boundedCall(client.permissionDecision({ handoffId: task.handoff.id, leaseVersion: task.leaseVersion, approvalId }, { signal, timeoutMs: budget }), budget, signal)
        if (isApprovalRecord(polled, task.handoff.id, task.leaseVersion, approvalId)) {
          record = polled
        } else {
          onError?.(new RemoteWorkerRpcError("WORKER_BAD_APPROVAL_RESPONSE", "permissionDecision returned a malformed approval record"))
        }
      }
    } catch (error: unknown) {
      // Lease/authorization loss is terminal; transient transport/RPC failures retry only until the local deadline and never auto-approve.
      if (error instanceof RemoteWorkerRpcError && (error.code === "channel/lease-invalid" || error.code === "approval/not-found" || error.code === "handoff/not-found" || error.code === "channel/forbidden" || error.code === "channel/not-found")) return "canceled"
    }
    if (record !== undefined) {
      const outcome = resolvedPermission(record.status)
      if (record.expiresAt <= Date.now() && (outcome === undefined || outcome === "approved")) {
        // Local clock expiry withdraws through the same Worker-only RPC; Host time stays authoritative if clocks differ.
        if (approvalId !== undefined) await withdrawHumanPermission(client, task.handoff.id, task.leaseVersion, approvalId, "timed_out", signal, cancelTimeoutMs)
        return "expired"
      }
      if (outcome !== undefined) {
        if (signal.aborted) {
          if (outcome === "approved" && approvalId !== undefined) await withdrawHumanPermission(client, task.handoff.id, task.leaseVersion, approvalId, "aborted", signal, cancelTimeoutMs)
          return "canceled"
        }
        return outcome
      }
    }
    const remaining = deadline - Date.now()
    if (remaining <= 0) break
    await delay(Math.min(boundedPoll, remaining), signal)
  }
  if (approvalId === undefined && requestPermissionSent) {
    // The Host may have committed a pending approval before the original response
    // was lost to abort/timeout. Re-read it idempotently with the same request id and
    // withdraw it; this reconciliation never changes the fail-closed local outcome.
    try {
      const reconciled: unknown = await boundedCall(client.requestPermission(permissionInput, { timeoutMs: reconcileTimeoutMs }), reconcileTimeoutMs)
      if (isApprovalRecord(reconciled, task.handoff.id, task.leaseVersion)) approvalId = reconciled.id
    } catch { /* Local fail-closed outcome stands; Host expiry/lease reconciliation remains authoritative. */ }
  }
  if (approvalId !== undefined) await withdrawHumanPermission(client, task.handoff.id, task.leaseVersion, approvalId, signal.aborted ? "aborted" : "timed_out", signal, cancelTimeoutMs)
  return signal.aborted ? "canceled" : "expired"
}

/** Build a live daemon worker from config, resolving the PAT only at start. */
export function createDaemonWorker(config: WorkerDaemonConfig, env: NodeJS.ProcessEnv = process.env, exec?: KeychainReader): ChannelWorker {
  const token = resolveWorkerToken(config.token, env, exec)
  const client = new RemoteWorkerChannelClient({ baseUrl: config.baseUrl, token })
  let runtime: ChannelWorkerRuntime
  if (config.runtime.kind === "dsh") {
    const dsh = config.runtime
    runtime = new DshAcpRuntime({
      ...dsh,
      ...(dsh.permission === "ask" ? { onPermissionRequest: (task, prompt, signal) => askHumanPermission(client, task, prompt, signal, dsh.permissionTimeoutMs ?? RUNTIME_PERMISSION_TTL_MS, dsh.permissionPollMs ?? 250, config.onError) } : {}),
    })
  } else if (config.runtime.transport === "acp") {
    const openCode = config.runtime
    runtime = new OpenCodeAcpRuntime({
      command: openCode.command, cwd: openCode.cwd,
      ...(openCode.timeoutMs === undefined ? {} : { timeoutMs: openCode.timeoutMs }),
      ...(openCode.startupTimeoutMs === undefined ? {} : { startupTimeoutMs: openCode.startupTimeoutMs }),
      permission: openCode.permission ?? "deny",
      ...(openCode.permission === "ask" ? { onPermissionRequest: (task, prompt, signal) => askHumanPermission(client, task, prompt, signal, openCode.permissionTimeoutMs ?? RUNTIME_PERMISSION_TTL_MS, openCode.permissionPollMs ?? 250, config.onError) } : {}),
    })
  } else {
    runtime = new OpenCodeCliRuntime(config.runtime)
  }
  const options: WorkerOptions = {
    member: config.member, client, runtime,
    runtimeName: config.runtime.kind,
    ...(config.workerId === undefined ? {} : { workerId: config.workerId }),
    heartbeatMs: config.heartbeatMs ?? 60_000,
    pollMs: config.pollMs ?? 500,
    ...(config.onError === undefined ? {} : { onError: config.onError }),
  }
  return new ChannelWorker(options)
}

/** Run until launchd/user sends SIGTERM/SIGINT or the supplied signal aborts. */
export async function runWorkerDaemon(config: WorkerDaemonConfig, signal: AbortSignal, env: NodeJS.ProcessEnv = process.env, exec?: KeychainReader): Promise<void> {
  const worker = createDaemonWorker(config, env, exec)
  await worker.run(signal)
}

const xml = (value: string): string => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("\"", "&quot;").replaceAll("'", "&apos;")

export interface LaunchdWorkerSpec {
  /** Unique launchd job label, e.g. local.matter.agent-channel.worker.opencode. */
  readonly label: string
  /** Absolute executable + args; usually bun/node + worker-daemon.mjs. */
  readonly programArguments: readonly string[]
  readonly workingDirectory?: string
  /** Non-secret environment only; never include PAT literals. */
  readonly environment?: Readonly<Record<string, string>>
  readonly runAtLoad?: boolean
  readonly keepAlive?: boolean
  readonly logPath?: string
}

/** Render a user LaunchAgent plist. Installation into ~/Library/LaunchAgents is deployment-owned. */
export function renderLaunchdPlist(spec: LaunchdWorkerSpec): string {
  if (!/^[A-Za-z0-9._-]+$/.test(spec.label) || spec.programArguments.length === 0) throw new Error("launchd label and programArguments are required")
  for (const [key, value] of Object.entries(spec.environment ?? {})) {
    if (/PAT|TOKEN|SECRET|PASSWORD/i.test(key) || /gho_|Bearer\s|channel\.work|(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/i.test(value)) throw new Error(`launchd environment ${key} must not contain secrets; use token.envVar/keychain reference`)
  }
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>', '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>', `  <key>Label</key><string>${xml(spec.label)}</string>`, '  <key>ProgramArguments</key><array>',
    ...spec.programArguments.map(arg => `    <string>${xml(arg)}</string>`), '  </array>',
    ...(spec.workingDirectory === undefined ? [] : ['  <key>WorkingDirectory</key>', `  <string>${xml(spec.workingDirectory)}</string>`]),
    ...(Object.keys(spec.environment ?? {}).length === 0 ? [] : ['  <key>EnvironmentVariables</key><dict>', ...Object.entries(spec.environment ?? {}).flatMap(([k, v]) => [`    <key>${xml(k)}</key>`, `    <string>${xml(v)}</string>`]), '  </dict>']),
    `  <key>RunAtLoad</key><${spec.runAtLoad === false ? "false" : "true"}/>`, `  <key>KeepAlive</key><${spec.keepAlive === false ? "false" : "true"}/>`,
    ...(spec.logPath === undefined ? [] : ['  <key>StandardOutPath</key>', `  <string>${xml(spec.logPath)}</string>`, '  <key>StandardErrorPath</key>', `  <string>${xml(spec.logPath)}</string>`]),
    '</dict></plist>', '',
  ]
  return lines.join("\n")
}
