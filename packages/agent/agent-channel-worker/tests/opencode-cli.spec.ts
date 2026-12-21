import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, it } from "vitest"
import { OpenCodeCliRuntime, WorkerTaskError, parseOpenCodeOutput } from "../src/index.ts"

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function fakeOpenCode(): { command: string; cwd: string } {
  const dir = mkdtempSync(join(tmpdir(), "matter-opencode-cli-"))
  dirs.push(dir)
  const command = join(dir, "fake-opencode.mjs")
  writeFileSync(command, `#!/usr/bin/env node
import { writeFileSync } from "node:fs"
const args = process.argv.slice(2)
if (process.env.FAKE_OPENCODE_CWD !== process.cwd()) process.exit(9)
if (args[0] !== "run" || args[1] !== "--format" || args[2] !== "json" || args[3] !== "--session") process.exit(5)
const prompt = args.at(-1)
if (prompt === "fail") { console.error("permission denied"); process.exit(3) }
if (prompt === "empty") process.exit(0)
if (prompt === "json usage") {
  const events = [
    { type: "step_start", part: { type: "step-start" } },
    { type: "tool_use", part: { id: "call-1", type: "tool", tool: "bash", state: { status: "completed" } } },
    { type: "tool_use", part: { id: "call-1", type: "tool", tool: "bash", state: { status: "completed" } } },
    { type: "step_finish", part: { type: "step-finish", cost: 0.0000125, tokens: { input: 100, output: 10, reasoning: 5, cache: { read: 20, write: 2 } } } },
    { type: "text", part: { type: "text", text: "json-usage-ok" } },
  ]
  for (const event of events) process.stdout.write(JSON.stringify(event) + "\\n")
  process.exit(0)
}
if (prompt === "ignore term") {
  process.on("SIGTERM", () => {})
  writeFileSync(process.env.FAKE_OPENCODE_PID_FILE, String(process.pid))
  process.stdout.write(JSON.stringify({ type: "text", part: { text: "partial" } }) + "\\n")
  setInterval(() => {}, 1000)
} else {
  process.stdout.write("OPENCODE:" + args.slice(2).join("|") + "\\n")
}
`)
  chmodSync(command, 0o755)
  return { command, cwd: dir }
}

function task(bodyMd: string, signal = new AbortController().signal) {
  return { handoff: {}, requestMessage: { bodyMd }, leaseVersion: 1, signal, heartbeat: () => { throw new Error("unused") } } as never
}

it("uses the dedicated session, pinned model/agent and worker cwd without auto approval", async () => {
  const { command, cwd } = fakeOpenCode()
  const runtime = new OpenCodeCliRuntime({ command, cwd, sessionId: "worker-oc-1", model: "provider/model", agent: "build", env: { FAKE_OPENCODE_CWD: realpathSync(cwd) }, timeoutMs: 5_000 })
  expect(await runtime.execute(task("do work"))).toEqual({ output: "OPENCODE:json|--session|worker-oc-1|--model|provider/model|--agent|build|do work" })
  const explicit = await new OpenCodeCliRuntime({ command, cwd, sessionId: "worker-oc-2", autoApprove: true, env: { FAKE_OPENCODE_CWD: realpathSync(cwd) }, timeoutMs: 5_000 }).execute(task("do work"))
  expect(typeof explicit === "string" ? explicit : explicit.output).toContain("--auto")
})

it("reports explicit OpenCode token and tool usage from JSON step events while preserving plain fallback", async () => {
  expect(parseOpenCodeOutput("plain compatible output\n")).toEqual({ output: "plain compatible output", recognizedJson: false })
  const parsed = parseOpenCodeOutput([
    JSON.stringify({ type: "tool_use", part: { id: "call-1", type: "tool", tool: "bash" } }),
    JSON.stringify({ type: "tool_use", part: { id: "call-1", type: "tool", tool: "bash-state-update" } }),
    JSON.stringify({ type: "step_finish", part: { cost: 0.0015, tokens: { input: 100, output: 10, reasoning: 5, cache: { read: 20, write: 2 } } } }),
    JSON.stringify({ type: "step_finish", part: { cost: 0.00025, tokens: { input: 7, output: 3, cache: { read: 0, write: 0 } } } }),
    JSON.stringify({ type: "text", part: { text: "usage " } }),
    JSON.stringify({ type: "text", part: { text: "ok" } }),
  ].join("\n"))
  expect(parsed).toEqual({ output: "usage ok", recognizedJson: true, usage: { tokenUnits: 147, toolCalls: 1, costMicros: 1750, source: "opencode-json:step_finish.tokens+cost+unique.tool_use" } })
  const { command, cwd } = fakeOpenCode()
  const runtime = new OpenCodeCliRuntime({ command, cwd, sessionId: "s", env: { FAKE_OPENCODE_CWD: realpathSync(cwd) }, timeoutMs: 5_000 })
  expect(await runtime.execute(task("json usage"))).toEqual({ output: "json-usage-ok", usage: { tokenUnits: 137, toolCalls: 1, costMicros: 13, source: "opencode-json:step_finish.tokens+cost+unique.tool_use" } })
})

it("classifies exit failures, empty output, missing binaries and pre-aborted tasks as non-retryable", async () => {
  const { command, cwd } = fakeOpenCode()
  const env = { FAKE_OPENCODE_CWD: realpathSync(cwd) }
  const runtime = new OpenCodeCliRuntime({ command, cwd, sessionId: "s", env, timeoutMs: 5_000 })
  await expect(runtime.execute(task("fail"))).rejects.toMatchObject({ code: "OPENCODE_FAILED", retryable: false })
  await expect(runtime.execute(task("empty"))).rejects.toMatchObject({ code: "OPENCODE_EMPTY_RESULT", retryable: false })
  const bad = new OpenCodeCliRuntime({ command: "/no/such/opencode", cwd, sessionId: "s", timeoutMs: 1_000 })
  await expect(bad.execute(task("x"))).rejects.toMatchObject({ code: "OPENCODE_START_FAILED", retryable: false })
  const aborted = new AbortController()
  aborted.abort()
  await expect(runtime.execute(task("x", aborted.signal))).rejects.toMatchObject({ code: "ABORTED", retryable: false })
  expect(new WorkerTaskError("X", "x", false)).toBeInstanceOf(Error)
})

it("escalates SIGTERM to SIGKILL and waits for an unresponsive OpenCode child to exit", async () => {
  const { command, cwd } = fakeOpenCode()
  const pidFile = join(cwd, "opencode.pid")
  const runtime = new OpenCodeCliRuntime({
    command, cwd, sessionId: "s",
    env: { FAKE_OPENCODE_CWD: realpathSync(cwd), FAKE_OPENCODE_PID_FILE: pidFile },
    timeoutMs: 2_000,
  })
  const started = Date.now()
  await expect(runtime.execute(task("ignore term"))).rejects.toMatchObject({ code: "OPENCODE_TIMEOUT", retryable: false })
  const pid = Number(readFileSync(pidFile, "utf8"))
  expect(Number.isInteger(pid) && pid > 0).toBe(true)
  expect(() => process.kill(pid, 0)).toThrow()
  expect(Date.now() - started).toBeLessThan(8_000)
}, 15_000)
