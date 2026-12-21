#!/usr/bin/env node
/**
 * Reusable live loopback smoke for Agent Channel.
 *
 * Starts a real Matter HTTP server on an ephemeral 127.0.0.1 port backed by a
 * temporary SQLite database, then drives ChannelWorker through the authenticated
 * remote Worker RPC with a real DSH ACP or OpenCode CLI process.
 *
 * Usage:
 *   MATTER_CHANNEL_RUNTIME=dsh pnpm exec tsx packages/agent/agent-channel-worker/scripts/live-smoke.ts
 *   MATTER_CHANNEL_RUNTIME=opencode pnpm exec tsx packages/agent/agent-channel-worker/scripts/live-smoke.ts
 *
 * This is a live model test: it consumes the DSH/OpenCode account's model quota.
 * The prompt explicitly forbids tools; this smoke validates transport/session
 * plumbing, not tool approval or workspace mutation.
 */

import { existsSync, mkdtempSync, rmSync } from "node:fs"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createAgentChannelService } from "@matter/agent-channel"
import { createIdentityService } from "@matter/identity"
import { createMatterHttpServer } from "@matter/mcp"
import { openMatterDb } from "@matter/storage-sqlite"
import { ChannelWorker, DshAcpRuntime, OpenCodeCliRuntime, RemoteWorkerChannelClient, type ChannelWorkerRuntime } from "../src/index.ts"

const runtimeKind = process.env["MATTER_CHANNEL_RUNTIME"] ?? "dsh"
if (runtimeKind !== "dsh" && runtimeKind !== "opencode") {
  console.error("MATTER_CHANNEL_RUNTIME must be dsh or opencode")
  process.exit(2)
}
const dshBin = process.env["MATTER_DSH_BIN"] ?? "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh"
const opencodeBin = process.env["MATTER_OPENCODE_BIN"] ?? "opencode"
if (runtimeKind === "dsh" && !existsSync(dshBin)) {
  console.error(`DSH binary not found: ${dshBin}; set MATTER_DSH_BIN`)
  process.exit(2)
}
const dir = mkdtempSync(join(tmpdir(), `matter-live-${runtimeKind}-`))
const work = mkdtempSync(join(tmpdir(), `matter-live-${runtimeKind}-work-`))
let db: ReturnType<typeof openMatterDb> | undefined
let server: ReturnType<typeof createMatterHttpServer> | undefined
const expected = `matter-live-${runtimeKind}-ok`
try {
  db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-LIVE" })
  const identity = createIdentityService(db)
  identity.createOwner({ requestId: "owner", email: "owner@live.test", name: "Owner", workspaceSlug: "live", workspaceName: "Live", password: "not-used-password" })
  const agent = identity.addMember({ requestId: "agent", workspaceId: "WS-LIVE", email: `${runtimeKind}@live.test`, name: `${runtimeKind} worker`, role: "member", kind: "agent" })
  const pat = identity.createPersonalToken({ requestId: "pat", userId: agent.userId, name: "live-worker-host", scopes: ["channel.work"] })
  const owner = { memberId: "USR-1", role: "owner" as const }
  const workerMember = { memberId: agent.userId, role: "member" as const }
  const channels = createAgentChannelService(db, { workspaceId: "WS-LIVE" })
  const channel = channels.createChannel(owner, { requestId: "ch-live", name: "live-loopback", policy: { leaseMs: 180_000, maxAttempts: 2, retryBaseMs: 500 } })
  channels.addParticipant(owner, channel.id, workerMember.memberId, "worker")
  const { handoff } = channels.requestHandoff(owner, {
    requestId: "task-live", channelId: channel.id, assigneeId: workerMember.memberId,
    bodyMd: `Reply with exactly: ${expected}. Do not call any tools.`,
  })
  server = createMatterHttpServer({ db, workspaceId: "WS-LIVE" })
  await new Promise<void>(resolve => server?.listen(0, "127.0.0.1", resolve))
  const baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
  const client = new RemoteWorkerChannelClient({ baseUrl, token: pat.token, timeoutMs: 15_000 })
  const runtime: ChannelWorkerRuntime = runtimeKind === "dsh"
    ? new DshAcpRuntime({
      command: dshBin, cwd: work, timeoutMs: Number(process.env["MATTER_CHANNEL_TIMEOUT_MS"] ?? 120_000),
      profile: process.env["MATTER_DSH_PROFILE"] ?? "acp",
      permission: process.env["MATTER_DSH_PERMISSION"] === "allow-once" ? "allow-once" : "deny",
      ...(process.env["DSH_HOME"] === undefined ? {} : { env: { DSH_HOME: process.env["DSH_HOME"] } }),
    })
    : new OpenCodeCliRuntime({
      command: opencodeBin, cwd: work, timeoutMs: Number(process.env["MATTER_CHANNEL_TIMEOUT_MS"] ?? 180_000),
      sessionId: process.env["MATTER_OPENCODE_SESSION"] ?? `ses_matter_smoke_${Date.now()}`,
      ...(process.env["MATTER_OPENCODE_MODEL"] === undefined ? {} : { model: process.env["MATTER_OPENCODE_MODEL"] }),
      ...(process.env["MATTER_OPENCODE_AGENT"] === undefined ? {} : { agent: process.env["MATTER_OPENCODE_AGENT"] }),
      ...(process.env["MATTER_OPENCODE_AUTO"] === "1" ? { autoApprove: true } : {}),
    })
  const worker = new ChannelWorker({ member: workerMember, client, runtime, heartbeatMs: 30_000, pollMs: 100, onError: error => console.error("worker error", error) })
  const started = Date.now()
  const handled = await worker.runOnce(new AbortController().signal)
  const final = channels.getHandoff(owner, handoff.id)
  const messages = channels.readMessages(owner, channel.id).messages
  const result = messages.find(message => message.id === final.resultMessageId)
  console.log(JSON.stringify({
    runtime: runtimeKind, handled, elapsedMs: Date.now() - started, baseUrl,
    handoff: { id: final.id, status: final.status, attemptCount: final.attemptCount, errorCode: final.errorCode, errorMessage: final.errorMessage },
    messages: messages.map(message => ({ id: message.id, seq: message.seq, kind: message.kind, senderId: message.senderId, bodyMd: message.bodyMd })),
  }, null, 2))
  if (!handled || final.status !== "completed" || result?.bodyMd.trim() !== expected) {
    console.error(`live smoke failed: expected completed handoff with result ${expected}`)
    process.exitCode = 1
  }
} finally {
  if (server !== undefined) await new Promise<void>(resolve => server?.close(() => resolve()))
  db?.close()
  rmSync(dir, { recursive: true, force: true })
  rmSync(work, { recursive: true, force: true })
}
