import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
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
import { writeFileSync } from "node:fs"
const rl = readline.createInterface({ input: process.stdin })
const send = value => process.stdout.write(JSON.stringify(value) + "\\n")
let permissionId
rl.on("line", line => {
  const m = JSON.parse(line)
  if (m.id === 1) send({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } })
  if (m.id === 2) send({ jsonrpc: "2.0", id: 2, result: { sessionId: "session-test" } })
  if (m.id === 3) {
    if (m.params.prompt[0].text === "ignore term") {
      process.on("SIGTERM", () => {})
      writeFileSync(process.env.FAKE_DSH_PID_FILE, String(process.pid))
      setInterval(() => {}, 1000)
      return
    }
    if (m.params.prompt[0].text !== "run dsh") process.exit(2)
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "session-test", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hello " } } } })
    permissionId = 77
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "session-test", update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "bash", status: "in_progress" } } })
    send({ jsonrpc: "2.0", id: 77, method: "session/request_permission", params: { sessionId: "session-test", toolCall: { toolCallId: "t1" }, options: [{ optionId: "allow-once", kind: "allow_once" }, { optionId: "reject-once", kind: "reject_once" }] } })
  }
  if (m.id === 77 && m.result !== undefined) {
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "session-test", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "world " + (m.result.outcome.optionId ?? m.result.outcome.outcome) } } } })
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
  expect(result).toEqual({ output: "hello world allow-once", sessionId: "session-test", provider: "dsh", usage: { tokenUnits: 10, toolCalls: 1, source: "dsh-acp:usage_update.used.max+unique.tool_call" } })
})

it("rejects escalation by default and reports ACP failures as non-retryable worker errors", async () => {
  const { command, cwd } = fakeDsh()
  const runtime = new DshAcpRuntime({ command, cwd, timeoutMs: 5_000 })
  const result = await runtime.execute({
    handoff: {}, requestMessage: { bodyMd: "run dsh" }, leaseVersion: 1,
    signal: new AbortController().signal, heartbeat: () => { throw new Error("unused") },
  } as never)
  expect(result).toEqual({ output: "hello world reject-once", sessionId: "session-test", provider: "dsh", usage: { tokenUnits: 10, toolCalls: 1, source: "dsh-acp:usage_update.used.max+unique.tool_call" } })
  const bad = new DshAcpRuntime({ command: "/does/not/exist", cwd, timeoutMs: 1_000 })
  await expect(bad.execute({
    handoff: {}, requestMessage: { bodyMd: "x" }, leaseVersion: 1,
    signal: new AbortController().signal, heartbeat: () => { throw new Error("unused") },
  } as never)).rejects.toMatchObject({ code: "DSH_ACP_FAILED", retryable: false })
})

it("delegates DSH ask-mode permission prompts to an async human decision callback and fails closed on denial/error/absence", async () => {
  const { command, cwd } = fakeDsh()
  const task = { handoff: { id: "DSP-human" }, requestMessage: { bodyMd: "run dsh" }, leaseVersion: 1, signal: new AbortController().signal, heartbeat: () => { throw new Error("unused") } } as never
  const prompts: unknown[] = []
  const approved = new DshAcpRuntime({ command, cwd, permission: "ask", timeoutMs: 5_000, onPermissionRequest: async (_task, prompt) => { prompts.push(prompt); await new Promise(resolve => setTimeout(resolve, 10)); return "approved" } })
  expect(await approved.execute(task)).toMatchObject({ output: "hello world allow-once", usage: { tokenUnits: 10, toolCalls: 1 } })
  expect(prompts).toEqual([{ requestId: "77", toolCallId: "t1", toolTitle: "bash", options: [{ optionId: "allow-once", kind: "allow_once" }, { optionId: "reject-once", kind: "reject_once" }] }])
  const denied = new DshAcpRuntime({ command, cwd, permission: "ask", timeoutMs: 5_000, onPermissionRequest: async () => "denied" })
  expect(await denied.execute(task)).toMatchObject({ output: "hello world reject-once" })
  const expired = new DshAcpRuntime({ command, cwd, permission: "ask", timeoutMs: 5_000, onPermissionRequest: async () => "expired" })
  expect(await expired.execute(task)).toMatchObject({ output: "hello world reject-once" })
  const errored = new DshAcpRuntime({ command, cwd, permission: "ask", timeoutMs: 5_000, onPermissionRequest: async () => { throw new Error("approval transport unavailable") } })
  expect(await errored.execute(task)).toMatchObject({ output: "hello world reject-once" })
  const missingCallback = new DshAcpRuntime({ command, cwd, permission: "ask", timeoutMs: 5_000 })
  expect(await missingCallback.execute(task)).toMatchObject({ output: "hello world reject-once" })
})

it("propagates caller abort into pending human permission callbacks and cancels the ACP prompt without an allow", async () => {
  const { command, cwd } = fakeDsh()
  const controller = new AbortController()
  let observedAbort = false
  let notify: (() => void) | undefined
  const waiting = new Promise<void>(resolve => { notify = resolve })
  const runtime = new DshAcpRuntime({
    command, cwd, permission: "ask", timeoutMs: 5_000,
    onPermissionRequest: async (_task, _prompt, signal) => {
      notify?.()
      return await new Promise(resolve => {
        signal.addEventListener("abort", () => { observedAbort = true; resolve("canceled") }, { once: true })
      })
    },
  })
  const result = runtime.execute({ handoff: {}, requestMessage: { bodyMd: "run dsh" }, leaseVersion: 1, signal: controller.signal, heartbeat: () => { throw new Error("unused") } } as never).then(
    value => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  )
  await waiting
  expect(observedAbort).toBe(false)
  controller.abort()
  await expect(result).resolves.toMatchObject({ ok: false, error: { code: "ABORTED", retryable: false } })
  expect(observedAbort).toBe(true)
})

it("escalates SIGTERM to SIGKILL and waits for an unresponsive ACP child to exit", async () => {
  const { command, cwd } = fakeDsh()
  const pidFile = join(cwd, "dsh.pid")
  const runtime = new DshAcpRuntime({ command, cwd, permission: "deny", timeoutMs: 300, startupTimeoutMs: 5_000, env: { FAKE_DSH_PID_FILE: pidFile } } as never)
  const started = Date.now()
  await expect(runtime.execute({
    handoff: { id: "DSP-1" }, requestMessage: { bodyMd: "ignore term" }, leaseVersion: 1,
    signal: new AbortController().signal, heartbeat: () => { throw new Error("unused") },
  } as never)).rejects.toMatchObject({ code: "DSH_ACP_FAILED", retryable: false })
  const rawPid = readFileSync(pidFile, "utf8")
  const pid = Number(rawPid)
  expect(Number.isInteger(pid) && pid > 0).toBe(true)
  expect(() => process.kill(pid, 0)).toThrow()
  expect(Date.now() - started).toBeLessThan(5_000)
}, 15_000)
