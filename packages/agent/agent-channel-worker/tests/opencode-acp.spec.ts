import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, it } from "vitest"
import { OpenCodeAcpRuntime, WorkerTaskError, type OpenCodePermissionPrompt } from "../src/index.ts"

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function fakeOpenCode(): { command: string; cwd: string } {
  const dir = mkdtempSync(join(tmpdir(), "matter-opencode-acp-"))
  dirs.push(dir)
  const command = join(dir, "fake-acp.mjs")
  writeFileSync(command, [
    '#!/usr/bin/env node',
    'import readline from "node:readline"',
    'if (process.argv.length !== 3 || process.argv[2] !== "acp") process.exit(5)',
    'const rl = readline.createInterface({ input: process.stdin })',
    'const send = value => process.stdout.write(JSON.stringify(value) + "\\n")',
    'rl.on("line", line => {',
    ' const m = JSON.parse(line)',
    ' if (m.id === 1) send({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } })',
    ' if (m.id === 2) send({ jsonrpc: "2.0", id: 2, result: { sessionId: "oc-session" } })',
    ' if (m.id === 3) {',
    '  send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "oc-session", update: { sessionUpdate: "tool_call", toolCallId: "call-oc-1", title: "shell", kind: "execute", status: "pending" } } })',
    '  send({ jsonrpc: "2.0", id: 0, method: "session/request_permission", params: { sessionId: "oc-session", toolCall: { toolCallId: "call-oc-1", title: "printf protected", kind: "execute", status: "pending" }, options: [{ optionId: "once", kind: "allow_once" }, { optionId: "always", kind: "allow_always" }, { optionId: "reject", kind: "reject_once" }] } })',
    ' }',
    ' if (m.id === 0 && m.result !== undefined) {',
    '  const selected = m.result.outcome.optionId ?? m.result.outcome.outcome',
    '  if (selected === "once") {',
    '   send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "oc-session", update: { sessionUpdate: "tool_call_update", toolCallId: "call-oc-1", title: "printf protected", kind: "execute", status: "completed" } } })',
    '   send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "oc-session", update: { sessionUpdate: "usage_update", used: 17, size: 100 } } })',
    '   send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "oc-session", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "opencode allow-once " + selected } } } })',
    '   send({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } })',
    '  } else {',
    '   if (selected === "reject") send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "oc-session", update: { sessionUpdate: "tool_call_update", toolCallId: "call-oc-1", title: "printf protected", kind: "execute", status: "failed" } } })',
    '   send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "oc-session", update: { sessionUpdate: "usage_update", used: 9, size: 100 } } })',
    '   send({ jsonrpc: "2.0", id: 3, result: { stopReason: "cancelled" } })',
    '  }',
    ' }',
    '})',
    '',
  ].join("\n"))
  chmodSync(command, 0o755)
  return { command, cwd: dir }
}

function task() {
  return { handoff: {}, requestMessage: { bodyMd: "run gated OpenCode tool" }, leaseVersion: 1, signal: new AbortController().signal, heartbeat: () => { throw new Error("unused") } } as never
}

it("delegates an OpenCode permission prompt with its tool label and selects only allow_once after explicit approval", async () => {
  const { command, cwd } = fakeOpenCode()
  const prompts: OpenCodePermissionPrompt[] = []
  const runtime = new OpenCodeAcpRuntime({
    command, cwd, timeoutMs: 5_000, permission: "ask",
    onPermissionRequest: async (_task, prompt) => { prompts.push(prompt); await new Promise(resolve => setTimeout(resolve, 10)); return "approved" },
  })
  expect(await runtime.execute(task())).toEqual({
    output: "opencode allow-once once",
    sessionId: "oc-session",
    provider: "opencode",
    usage: { tokenUnits: 17, toolCalls: 1, source: "opencode-acp:usage_update.used.max+unique.tool_call" },
  })
  expect(prompts).toEqual([{
    requestId: "0", toolCallId: "call-oc-1", toolKind: "execute", toolTitle: "printf protected",
    options: [{ optionId: "once", kind: "allow_once" }, { optionId: "always", kind: "allow_always" }, { optionId: "reject", kind: "reject_once" }],
  }])
})

it("maps OpenCode denied, expired, canceled and missing-callback outcomes to non-retryable permission errors with partial usage", async () => {
  const { command, cwd } = fakeOpenCode()
  for (const [decision, code] of [["denied", "OPENCODE_PERMISSION_DENIED"], ["expired", "OPENCODE_PERMISSION_EXPIRED"], ["canceled", "OPENCODE_PERMISSION_CANCELED"]] as const) {
    const runtime = new OpenCodeAcpRuntime({ command, cwd, timeoutMs: 5_000, permission: "ask", onPermissionRequest: async () => decision })
    const error = await runtime.execute(task()).then(() => undefined, (reason: unknown) => reason)
    expect(error).toBeInstanceOf(WorkerTaskError)
    expect(error).toMatchObject({ code, retryable: false, usage: { tokenUnits: 9, toolCalls: 1, source: "opencode-acp:usage_update.used.max+unique.tool_call" } })
  }
  const thrown = new OpenCodeAcpRuntime({ command, cwd, timeoutMs: 5_000, permission: "ask", onPermissionRequest: () => { throw new Error("approval transport down") } })
  await expect(thrown.execute(task())).rejects.toMatchObject({ code: "OPENCODE_PERMISSION_DENIED", retryable: false })
  const missing = new OpenCodeAcpRuntime({ command, cwd, timeoutMs: 5_000, permission: "ask" })
  await expect(missing.execute(task())).rejects.toMatchObject({ code: "OPENCODE_PERMISSION_DENIED", retryable: false })
  const staticDeny = new OpenCodeAcpRuntime({ command, cwd, timeoutMs: 5_000 })
  await expect(staticDeny.execute(task())).rejects.toMatchObject({ code: "OPENCODE_PERMISSION_DENIED", retryable: false })
})
