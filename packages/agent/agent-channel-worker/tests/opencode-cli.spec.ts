import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, it } from "vitest"
import { OpenCodeCliRuntime, WorkerTaskError } from "../src/index.ts"

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function fakeOpenCode(): { command: string; cwd: string } {
  const dir = mkdtempSync(join(tmpdir(), "matter-opencode-cli-"))
  dirs.push(dir)
  const command = join(dir, "fake-opencode.mjs")
  writeFileSync(command, `#!/usr/bin/env node
const args = process.argv.slice(2)
if (process.env.FAKE_OPENCODE_CWD !== process.cwd()) process.exit(9)
if (args[0] !== "run" || args[1] !== "--session") process.exit(5)
const prompt = args.at(-1)
if (prompt === "fail") { console.error("permission denied"); process.exit(3) }
if (prompt === "empty") process.exit(0)
process.stdout.write("OPENCODE:" + args.slice(2).join("|") + "\\n")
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
  expect(await runtime.execute(task("do work"))).toBe("OPENCODE:worker-oc-1|--model|provider/model|--agent|build|do work")
  const explicit = new OpenCodeCliRuntime({ command, cwd, sessionId: "worker-oc-2", autoApprove: true, env: { FAKE_OPENCODE_CWD: realpathSync(cwd) }, timeoutMs: 5_000 })
  expect(await explicit.execute(task("do work"))).toContain("--auto")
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
