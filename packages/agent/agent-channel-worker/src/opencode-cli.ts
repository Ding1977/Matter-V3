/**
 * OpenCode CLI runtime adapter for Agent Channel workers.
 *
 * Uses the dedicated session bound to one worker and the public `opencode run`
 * command in the worker's working directory. The default text format is the
 * stable machine-facing stdout; no interactive session is reused and `--auto`
 * is never enabled unless the operator explicitly opts in. CLI/API version
 * compatibility is an operator concern and must be pinned during deployment.
 */

import { spawn } from "node:child_process"
import { WorkerTaskError, type ChannelWorkerRuntime, type WorkerTaskContext } from "./index.ts"

export interface OpenCodeCliRuntimeOptions {
  readonly command: string
  /** Dedicated session id created/reused only by this worker; never a user chat. */
  readonly sessionId: string
  readonly cwd: string
  readonly model?: string
  readonly agent?: string
  readonly env?: Readonly<Record<string, string>>
  readonly timeoutMs?: number
  /** Must stay false for unattended workers unless explicitly authorized. */
  readonly autoApprove?: boolean
  /** Optional extra CLI args for a pinned OpenCode-compatible build. */
  readonly extraArgs?: readonly string[]
}

/** Runtime that maps one handoff to one synchronous `opencode run` invocation. */
export class OpenCodeCliRuntime implements ChannelWorkerRuntime {
  constructor(private readonly options: OpenCodeCliRuntimeOptions) {}

  async execute(task: WorkerTaskContext): Promise<string> {
    if (task.signal.aborted) throw new WorkerTaskError("ABORTED", "worker task was cancelled before OpenCode started", false)
    if (task.requestMessage.bodyMd.trim() === "") throw new WorkerTaskError("EMPTY_PROMPT", "request message body is empty", false)
    const args = [
      "run", "--session", this.options.sessionId,
      ...(this.options.model === undefined ? [] : ["--model", this.options.model]),
      ...(this.options.agent === undefined ? [] : ["--agent", this.options.agent]),
      ...(this.options.autoApprove === true ? ["--auto"] : []),
      ...(this.options.extraArgs ?? []),
      task.requestMessage.bodyMd,
    ]
    return await new Promise<string>((resolve, reject) => {
      const child = spawn(this.options.command, args, {
        cwd: this.options.cwd,
        env: { ...process.env, ...(this.options.env ?? {}) },
        stdio: ["ignore", "pipe", "pipe"],
      })
      let stdout = ""
      let stderr = ""
      let settled = false
      const finish = (error: WorkerTaskError | undefined, output?: string): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        task.signal.removeEventListener("abort", abort)
        if (error === undefined) resolve(output ?? "")
        else reject(error)
      }
      const abort = (): void => {
        try { child.kill("SIGTERM") } catch {}
        finish(new WorkerTaskError("ABORTED", "OpenCode task cancelled", false))
      }
      const timer = setTimeout(() => {
        try { child.kill("SIGTERM") } catch {}
        finish(new WorkerTaskError("OPENCODE_TIMEOUT", `OpenCode run exceeded ${String(this.options.timeoutMs ?? 1_200_000)}ms`, false))
      }, this.options.timeoutMs ?? 1_200_000)
      if (typeof timer.unref === "function") timer.unref()
      task.signal.addEventListener("abort", abort, { once: true })
      child.stdout.setEncoding("utf8")
      child.stderr.setEncoding("utf8")
      child.stdout.on("data", (chunk: string) => { stdout = (stdout + chunk).slice(-200_000) })
      child.stderr.on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-4_000) })
      child.once("error", (error) => finish(new WorkerTaskError("OPENCODE_START_FAILED", error.message, false)))
      child.once("exit", (code, signal) => {
        if (settled) return
        const result = stdout.trim()
        if (code === 0 && result !== "") { finish(undefined, result); return }
        if (code === 0) { finish(new WorkerTaskError("OPENCODE_EMPTY_RESULT", "OpenCode exited successfully without assistant output", false)); return }
        const detail = stderr.trim().slice(-500)
        finish(new WorkerTaskError("OPENCODE_FAILED", `OpenCode exited code=${String(code)} signal=${String(signal)}${detail === "" ? "" : `; stderr: ${detail}`}`, false))
      })
    })
  }
}
