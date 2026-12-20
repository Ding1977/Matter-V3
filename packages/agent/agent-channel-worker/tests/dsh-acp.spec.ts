import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, it } from "vitest"
import { DshAcpRuntime } from "../src/index.ts"

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function fakeDsh(): { command: string; cwd: string } {
  const dir = mkdtempSync(join(tmpdir(), "matter-dsh-acp-"))
  dirs.push(dir)
  const command = join(dir, "fake-dsh.mjs")
  writeFileSync(command, `#!/usr/bin/env node
import readline from "node:readline"
const rl = readline.createInterface({ input: process.stdin })
const send = value => process.stdout.write(JSON.stringify(value) + "\\n")
let permissionId
rl.on("line", line => {
  const m = JSON.parse(line)
  if (m.id === 1) send({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } })
  if (m.id === 2) send({ jsonrpc: "2.0", id: 2, result: { sessionId: "session-test" } })
  if (m.id === 3) {
    if (m.params.prompt[0].text !== "run dsh") process.exit(2)
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "session-test", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hello " } } } })
    permissionId = 77
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "session-test", update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "bash", status: "in_progress" } } })
    send({ jsonrpc: "2.0", id: 77, method: "session/request_permission", params: { sessionId: "session-test", toolCall: { toolCallId: "t1" }, options: [{ optionId: "allow-once", kind: "allow_once" }, { optionId: "reject-once", kind: "reject_once" }] } })
  }
  if (m.id === 77 && m.result !== undefined) {
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "session-test", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "world " + m.result.outcome.optionId } } } })
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "session-test", update: { sessionUpdate: "usage_update", used: 10, size: 100 } } })
    send({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } })
  }
})
`)
  chmodSync(command, 0o755)
  return { command, cwd: dir }
}

it("runs one handoff as a dedicated ACP session, answers permissions once and returns committed assistant text", async () => {
  const { command, cwd } = fakeDsh()
  const runtime = new DshAcpRuntime({ command, cwd, permission: "allow-once", timeoutMs: 5_000 })
  const result = await runtime.execute({
    handoff: {}, requestMessage: { bodyMd: "run dsh" }, leaseVersion: 1,
    signal: new AbortController().signal, heartbeat: () => { throw new Error("unused") },
  } as never)
  expect(result).toEqual({ output: "hello world allow-once", usage: { tokenUnits: 10, toolCalls: 1, source: "dsh-acp:usage_update.used.max+unique.tool_call" } })
})

it("rejects escalation by default and reports ACP failures as non-retryable worker errors", async () => {
  const { command, cwd } = fakeDsh()
  const runtime = new DshAcpRuntime({ command, cwd, timeoutMs: 5_000 })
  const result = await runtime.execute({
    handoff: {}, requestMessage: { bodyMd: "run dsh" }, leaseVersion: 1,
    signal: new AbortController().signal, heartbeat: () => { throw new Error("unused") },
  } as never)
  expect(result).toEqual({ output: "hello world reject-once", usage: { tokenUnits: 10, toolCalls: 1, source: "dsh-acp:usage_update.used.max+unique.tool_call" } })
  const bad = new DshAcpRuntime({ command: "/does/not/exist", cwd, timeoutMs: 1_000 })
  await expect(bad.execute({
    handoff: {}, requestMessage: { bodyMd: "x" }, leaseVersion: 1,
    signal: new AbortController().signal, heartbeat: () => { throw new Error("unused") },
  } as never)).rejects.toMatchObject({ code: "DSH_ACP_FAILED", retryable: false })
})
