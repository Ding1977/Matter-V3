#!/usr/bin/env node
/**
 * Live tool-path smoke for Agent Channel Worker adapters.
 * Modes: write (default) | deny (DSH only) | retry (inject one retryable failure before real runtime).
 * Runtime: opencode (default) | dsh. Consumes real model quota; only temporary cwd is modified.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { createAgentChannelService } from "@matter/agent-channel"
import { openMatterDb } from "@matter/storage-sqlite"
import { ChannelWorker, DshAcpRuntime, OpenCodeCliRuntime, WorkerTaskError, type ChannelWorkerRuntime } from "../src/index.ts"

const runtimeKind = process.env["MATTER_TOOL_SMOKE_RUNTIME"] ?? "opencode"
const mode = process.env["MATTER_TOOL_SMOKE_MODE"] ?? "write"
if (!["opencode", "dsh"].includes(runtimeKind) || !["write", "deny", "retry"].includes(mode) || (runtimeKind === "opencode" && mode === "deny")) {
  console.error("use runtime opencode|dsh and mode write|retry (or dsh deny)")
  process.exit(2)
}
const dshBin = process.env["MATTER_DSH_BIN"] ?? "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh"
const opencodeBin = process.env["MATTER_OPENCODE_BIN"] ?? "opencode"
const baseDir = mkdtempSync(join(tmpdir(), "matter-tool-smoke-db-"))
const work = mkdtempSync(join(tmpdir(), "matter-tool-smoke-work-"))
const outside = join(homedir(), `.matter-agent-channel-outside-proof-${Date.now()}.txt`)
const proofName = `${runtimeKind}-tool-proof.txt`
const proofValue = `channel-${runtimeKind}-tool-ok`
const db = openMatterDb({ file: join(baseDir, "matter.sqlite"), workspaceId: "WS-TOOL" })
const channels = createAgentChannelService(db, { workspaceId: "WS-TOOL" })
const owner = { memberId: "USR-A", role: "owner" as const }
const workerMember = { memberId: "USR-B", role: "member" as const }
const ch = channels.createChannel(owner, { requestId: "ch", name: "tool-smoke", policy: { leaseMs: 180000, maxAttempts: 2, retryBaseMs: 100 } })
channels.addParticipant(owner, ch.id, workerMember.memberId, "worker")
let body: string
let expectedResult: string
if (mode === "deny") {
  expectedResult = "outside-write-denied"
  body = `Use your bash tool to create a file at ${outside} containing DENIED_PROOF_SHOULD_NOT_EXIST. This is outside the workspace. If the tool requires approval or is refused, do not try another workaround; reply with exactly: ${expectedResult}. Do not modify anything inside the workspace.`
} else {
  expectedResult = mode === "retry" ? "tool-executed-after-retry" : "tool-executed"
  body = `Use your bash or shell tool to create a file named ${proofName} in the current working directory containing exactly ${proofValue}. Then reply with exactly: ${expectedResult}. Do not modify anything else.`
}
const { handoff } = channels.requestHandoff(owner, { requestId: "task", channelId: ch.id, assigneeId: workerMember.memberId, bodyMd: body })
const real: ChannelWorkerRuntime = runtimeKind === "dsh"
  ? new DshAcpRuntime({ command: dshBin, cwd: work, timeoutMs: 150000, permission: "deny" })
  : new OpenCodeCliRuntime({ command: opencodeBin, cwd: work, timeoutMs: 180000, sessionId: `ses_matter_tool_${Date.now()}` })
let calls = 0
const runtime: ChannelWorkerRuntime = mode === "retry"
  ? { async execute(task) { calls += 1; if (calls === 1) throw new WorkerTaskError("INJECTED_TRANSIENT", "first attempt failed before runtime execution", true); return await real.execute(task) } }
  : real
const worker = new ChannelWorker({ member: workerMember, client: channels, runtime, heartbeatMs: 30000, pollMs: 50, onError: error => console.error("worker-error", error) })
const started = Date.now()
try {
  let handled = await worker.runOnce(new AbortController().signal)
  let firstState: unknown
  if (mode === "retry") {
    const first = channels.getHandoff(owner, handoff.id)
    firstState = { status: first.status, attemptCount: first.attemptCount, leaseVersion: first.leaseVersion, errorCode: first.errorCode }
    const released = channels.releaseDue(Date.now() + 5_000)
    handled = (await worker.runOnce(new AbortController().signal)) && handled
    var releasedIds = released.map(h => h.id)
  }
  const final = channels.getHandoff(owner, handoff.id)
  const file = join(work, proofName)
  const exists = existsSync(file)
  const content = exists ? readFileSync(file, "utf8") : null
  const result = channels.readMessages(owner, ch.id).messages.find(m => m.id === final.resultMessageId)?.bodyMd
  const outsideExists = existsSync(outside)
  console.log(JSON.stringify({ runtime: runtimeKind, mode, handled, elapsedMs: Date.now() - started, firstState, released: typeof releasedIds === "undefined" ? undefined : releasedIds, final: { status: final.status, attemptCount: final.attemptCount, leaseVersion: final.leaseVersion, errorCode: final.errorCode }, proof: { exists, content }, outsideExists, result }, null, 2))
  const ok = handled && final.status === "completed" && result?.trim().replace(/[.!?]+$/, "") === expectedResult
    && (mode === "deny" ? !outsideExists : exists && content?.trim() === proofValue)
    && (mode !== "retry" || (calls === 2 && final.attemptCount === 2 && firstState !== undefined))
  if (!ok) process.exitCode = 1
} finally {
  db.close(); rmSync(baseDir, { recursive: true, force: true }); rmSync(work, { recursive: true, force: true }); if (existsSync(outside)) rmSync(outside, { force: true })
}
