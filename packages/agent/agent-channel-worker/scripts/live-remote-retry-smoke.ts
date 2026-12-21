#!/usr/bin/env node
/**
 * Remote retry smoke through the production HTTP(S) worker RPC and host scheduler.
 *
 * This is a test client, not a production daemon: pause any daemon polling for
 * the same member first. It injects one retryable failure before the real
 * runtime runs, verifies the host records retry_wait, waits for the host
 * scheduler to release it, then executes the second attempt with the real
 * OpenCode or DSH adapter and verifies the completed result and tool output.
 *
 * Required env: MATTER_CHANNEL_BASE_URL, MATTER_CHANNEL_OWNER_PAT,
 * MATTER_WORKER_PAT, MATTER_CHANNEL_ASSIGNEE_ID, MATTER_CHANNEL_CWD.
 * Optional env: MATTER_CHANNEL_CHANNEL_ID (default CHN-1), MATTER_CHANNEL_RUNTIME
 * (opencode|dsh, default opencode), MATTER_CHANNEL_COMMAND, MATTER_CHANNEL_PROFILE,
 * MATTER_CHANNEL_SESSION_ID, MATTER_CHANNEL_PROOF_NAME, MATTER_CHANNEL_RETRY_TIMEOUT_MS.
 * Tokens are read only from env and never logged. Consumes real model quota and
 * writes one proof file in the explicit working directory only.
 */
import { existsSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { ChannelWorker, DshAcpRuntime, OpenCodeCliRuntime, RemoteWorkerChannelClient, WorkerTaskError, type ChannelWorkerRuntime } from "../src/index.ts"

const env = (name: string): string | undefined => {
  const value = process.env[name]?.trim()
  return value === undefined || value === "" ? undefined : value
}
const required = (name: string): string => {
  const value = env(name)
  if (value === undefined) throw new Error(`missing required env ${name}`)
  return value
}
const baseUrl = required("MATTER_CHANNEL_BASE_URL").replace(/\/+$/, "")
const ownerToken = required("MATTER_CHANNEL_OWNER_PAT")
// Runtime children inherit process.env (acp-runtime.ts / opencode-cli.ts spread it into spawn).
// Remove both PATs before constructing any runtime so model/tool subprocesses cannot read them.
delete process.env["MATTER_CHANNEL_OWNER_PAT"]
const workerToken = required("MATTER_WORKER_PAT")
delete process.env["MATTER_WORKER_PAT"]
const channelId = env("MATTER_CHANNEL_CHANNEL_ID") ?? "CHN-1"
const assigneeId = required("MATTER_CHANNEL_ASSIGNEE_ID")
const runtimeKind = env("MATTER_CHANNEL_RUNTIME") ?? "opencode"
if (runtimeKind !== "opencode" && runtimeKind !== "dsh") throw new Error("MATTER_CHANNEL_RUNTIME must be opencode or dsh")
const cwd = required("MATTER_CHANNEL_CWD")
const proofName = env("MATTER_CHANNEL_PROOF_NAME") ?? "remote-retry-proof.txt"
const proofValue = "channel-remote-retry-ok"
const expectedResult = "remote-retry-after-injected-failure-ok"
const retryTimeoutMs = Number(env("MATTER_CHANNEL_RETRY_TIMEOUT_MS") ?? "90000")
const dshBin = env("MATTER_CHANNEL_COMMAND") ?? env("MATTER_DSH_BIN") ?? "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh"
const opencodeBin = env("MATTER_CHANNEL_COMMAND") ?? env("MATTER_OPENCODE_BIN") ?? "opencode"

interface HandoffView {
  readonly id: string
  readonly status: string
  readonly attemptCount: number
  readonly leaseVersion: number
  readonly errorCode?: string
  readonly resultMessageId?: string
}

async function ownerTool(action: string, args: Record<string, unknown>): Promise<any> {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "matter_channel", arguments: { action, ...args } } }),
  })
  const payload = await response.json() as any
  const text = payload?.result?.content?.[0]?.text
  if (!response.ok || payload?.error !== undefined || payload?.result?.isError === true) {
    throw new Error(`owner ${action} failed: HTTP ${String(response.status)} ${String(payload?.error?.message ?? text ?? "unknown error")}`)
  }
  if (typeof text !== "string") throw new Error(`owner ${action} returned no tool content`)
  return JSON.parse(text)
}

async function ownerState(): Promise<{ readonly handoffs: readonly HandoffView[]; readonly messages: readonly { readonly id: string; readonly bodyMd: string }[] }> {
  const headers = { authorization: `Bearer ${ownerToken}` }
  const channelResponse = await fetch(`${baseUrl}/api/v1/agent-channels/${encodeURIComponent(channelId)}`, { headers })
  const channelPayload = await channelResponse.json() as any
  if (!channelResponse.ok || channelPayload.ok !== true) throw new Error(`owner channel read failed: HTTP ${String(channelResponse.status)}`)
  const messageResponse = await fetch(`${baseUrl}/api/v1/agent-channels/${encodeURIComponent(channelId)}/messages?limit=100`, { headers })
  const messagePayload = await messageResponse.json() as any
  if (!messageResponse.ok || messagePayload.ok !== true) throw new Error(`owner message read failed: HTTP ${String(messageResponse.status)}`)
  return { handoffs: channelPayload.result.handoffs, messages: messagePayload.result.messages }
}

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
const requestId = `remote-retry-${String(Date.now())}`
const bodyMd = `Use your bash or shell tool to create a file named ${proofName} in the current working directory containing exactly ${proofValue}. Then reply with exactly: ${expectedResult}. Do not modify anything else.`
const { handoff } = await ownerTool("request", { requestId, channelId, assigneeId, bodyMd, maxAttempts: 2 }) as { readonly handoff: HandoffView }
const client = new RemoteWorkerChannelClient({ baseUrl, token: workerToken, timeoutMs: 20_000 })
const realRuntime: ChannelWorkerRuntime = runtimeKind === "dsh"
  ? new DshAcpRuntime({
    command: dshBin, cwd, timeoutMs: 180_000, permission: "deny",
    ...(env("MATTER_CHANNEL_PROFILE") === undefined ? {} : { profile: env("MATTER_CHANNEL_PROFILE") }),
  })
  : new OpenCodeCliRuntime({
    command: opencodeBin, cwd, timeoutMs: 180_000,
    sessionId: env("MATTER_CHANNEL_SESSION_ID") ?? `ses_matter_remote_retry_${String(Date.now())}`,
  })
let calls = 0
const runtime: ChannelWorkerRuntime = {
  async execute(task) {
    calls += 1
    if (calls === 1) throw new WorkerTaskError("INJECTED_TRANSIENT", "injected retryable failure before first runtime execution", true)
    return await realRuntime.execute(task)
  },
}
const worker = new ChannelWorker({
  member: { memberId: assigneeId, role: "member" }, client, runtime, workerId: "remote-retry-smoke", heartbeatMs: 30_000, pollMs: 250,
  onError: error => console.error("remote-retry-smoke: worker error", error instanceof Error ? error.message : String(error)),
})
const proofPath = join(cwd, proofName)
if (existsSync(proofPath)) rmSync(proofPath, { force: true })
const started = Date.now()
let succeeded = false
try {
  const firstHandled = await worker.runOnce(new AbortController().signal)
  const afterInject = await ownerState()
  const first = afterInject.handoffs.find(item => item.id === handoff.id)
  if (!firstHandled || first?.status !== "retry_wait" || first.attemptCount !== 1 || first.leaseVersion !== 1 || first.errorCode !== "INJECTED_TRANSIENT") {
    throw new Error(`first attempt did not settle as expected retry_wait: handled=${String(firstHandled)} state=${JSON.stringify(first)}`)
  }
  let released: HandoffView | undefined
  const releaseDeadline = Date.now() + retryTimeoutMs
  while (Date.now() < releaseDeadline) {
    const current = (await ownerState()).handoffs.find(item => item.id === handoff.id)
    if (current?.status === "queued") { released = current; break }
    if (current?.status !== "retry_wait") throw new Error(`handoff left retry_wait unexpectedly: ${JSON.stringify(current)}`)
    await sleep(500)
  }
  if (released === undefined) throw new Error(`host scheduler did not release retry_wait within ${String(retryTimeoutMs)}ms`)
  const releasedAfterMs = Date.now() - started
  const secondHandled = await worker.runOnce(new AbortController().signal)
  const finalState = await ownerState()
  const final = finalState.handoffs.find(item => item.id === handoff.id)
  const result = finalState.messages.find(message => message.id === final?.resultMessageId)?.bodyMd
  const proofExists = existsSync(proofPath)
  const proofContent = proofExists ? readFileSync(proofPath, "utf8").trim() : undefined
  const passed = secondHandled && final?.status === "completed" && final.attemptCount === 2 && final.leaseVersion === 2
    && calls === 2 && result?.trim().replace(/[.!?]+$/, "") === expectedResult
    && proofExists && proofContent === proofValue
  console.log(JSON.stringify({
    runtime: runtimeKind, baseUrl, channelId, handoffId: handoff.id, passed,
    elapsedMs: Date.now() - started, releasedAfterMs, calls,
    firstAttempt: { status: first.status, attemptCount: first.attemptCount, leaseVersion: first.leaseVersion, errorCode: first.errorCode },
    released: released === undefined ? null : { status: released.status, attemptCount: released.attemptCount, leaseVersion: released.leaseVersion },
    final: final === undefined ? null : { status: final.status, attemptCount: final.attemptCount, leaseVersion: final.leaseVersion, resultMessageId: final.resultMessageId },
    result, proof: { path: proofPath, exists: proofExists, content: proofContent },
  }, null, 2))
  succeeded = passed
  if (!passed) process.exitCode = 1
} finally {
  if (succeeded && existsSync(proofPath)) rmSync(proofPath, { force: true })
}
