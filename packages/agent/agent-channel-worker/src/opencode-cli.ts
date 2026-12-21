/**
 * OpenCode CLI runtime adapter for Agent Channel workers.
 *
 * Uses the dedicated session bound to one worker and the public
 * `opencode run --format json` command in the worker's working directory.
 * JSON step-finish token fields and unique tool_use parts are accumulated into
 * explicit usage telemetry; plain-text compatible builds still return text but
 * carry no invented token usage. `--auto` stays disabled unless explicitly set.
 */

import { spawn } from "node:child_process"
import type { ChannelUsageInput } from "@matter/agent-channel"
import { WorkerTaskError, type ChannelWorkerRuntime, type WorkerTaskResult, type WorkerTaskContext } from "./index.ts"
import { terminateChildProcess } from "./terminate.ts"

export interface OpenCodeCliRuntimeOptions {
  readonly command: string
  /** Dedicated session id created/reused only by that worker; never a user chat. */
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

interface ParsedOpenCodeOutput {
  readonly output: string
  readonly usage?: ChannelUsageInput
  readonly recognizedJson: boolean
}

const nonNegativeInteger = (value: unknown): number => typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0

/** Parse machine-readable OpenCode output; plain output is preserved as a compatibility fallback without telemetry. */
export function parseOpenCodeOutput(stdout: string): ParsedOpenCodeOutput {
  const texts: string[] = []
  let tokenUnits = 0
  let tokenSeen = false
  let costSeen = false
  let costUsdTotal = 0
  let recognizedJson = false
  const tools = new Set<string>()
  for (const line of stdout.split("\n")) {
    if (line.trim() === "") continue
    let event: Record<string, unknown>
    try { event = JSON.parse(line) as Record<string, unknown> } catch { continue }
    const part = (event["part"] ?? {}) as Record<string, unknown>
    const type = event["type"]
    if (type === "text" && typeof part["text"] === "string") {
      recognizedJson = true
      texts.push(part["text"])
    } else if (type === "tool_use") {
      recognizedJson = true
      const id = part["id"] ?? part["callID"] ?? part["tool"]
      if (typeof id === "string" && id !== "") tools.add(id)
    } else if (type === "step_finish") {
      recognizedJson = true
      const tokens = part["tokens"] as Record<string, unknown> | undefined
      if (tokens !== undefined && tokens !== null && typeof tokens === "object") {
        const cache = (tokens["cache"] ?? {}) as Record<string, unknown>
        const stepTotal = nonNegativeInteger(tokens["input"]) + nonNegativeInteger(tokens["output"]) + nonNegativeInteger(tokens["reasoning"]) + nonNegativeInteger(cache["read"]) + nonNegativeInteger(cache["write"])
        tokenUnits += stepTotal
        tokenSeen = true
      }
      const stepCost = part["cost"]
      if (typeof stepCost === "number" && Number.isFinite(stepCost) && stepCost >= 0) {
        costUsdTotal += stepCost
        costSeen = true
      }
    }
  }
  if (!recognizedJson) return { output: stdout.trim(), recognizedJson: false }
  const usage: ChannelUsageInput = {
    ...(tokenSeen ? { tokenUnits } : {}),
    toolCalls: tools.size,
    ...(costSeen ? { costMicros: Math.round(costUsdTotal * 1_000_000) } : {}),
    source: "opencode-json:step_finish.tokens+cost+unique.tool_use",
  }
  return { output: texts.join("").trim(), usage, recognizedJson: true }
}

/** Runtime that maps one handoff to one synchronous `opencode run --format json` invocation. */
export class OpenCodeCliRuntime implements ChannelWorkerRuntime {
  constructor(private readonly options: OpenCodeCliRuntimeOptions) {}

  async execute(task: WorkerTaskContext): Promise<WorkerTaskResult> {
    if (task.signal.aborted) throw new WorkerTaskError("ABORTED", "worker task was cancelled before OpenCode started", false)
    if (task.requestMessage.bodyMd.trim() === "") throw new WorkerTaskError("EMPTY_PROMPT", "request message body is empty", false)
    const args = [
      "run", "--format", "json", "--session", this.options.sessionId,
      ...(this.options.model === undefined ? [] : ["--model", this.options.model]),
      ...(this.options.agent === undefined ? [] : ["--agent", this.options.agent]),
      ...(this.options.autoApprove === true ? ["--auto"] : []),
      ...(this.options.extraArgs ?? []),
      task.requestMessage.bodyMd,
    ]
    return await new Promise<WorkerTaskResult>((resolve, reject) => {
      const child = spawn(this.options.command, args, {
        cwd: this.options.cwd,
        env: { ...process.env, ...(this.options.env ?? {}) },
        stdio: ["ignore", "pipe", "pipe"],
      })
      let stdout = ""
      let stderr = ""
      let settled = false
      let failure: WorkerTaskError | undefined
      let timer: NodeJS.Timeout | undefined
      const parsed = (): ParsedOpenCodeOutput => parseOpenCodeOutput(stdout)
      const settle = (error: WorkerTaskError | undefined, result?: WorkerTaskResult): void => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        task.signal.removeEventListener("abort", abort)
        if (error === undefined) resolve(result ?? { output: "" })
        else reject(error)
      }
      const cancel = (error: WorkerTaskError): void => {
        if (settled || failure !== undefined) return
        failure = error
        // Keep the request pending until the child has actually exited (SIGTERM, bounded grace, SIGKILL).
        void terminateChildProcess(child, 1_000).then(() => settle(error), () => settle(error))
      }
      const abort = (): void => {
        cancel(new WorkerTaskError("ABORTED", "OpenCode task cancelled", false, parsed().usage))
      }
      timer = setTimeout(() => {
        cancel(new WorkerTaskError("OPENCODE_TIMEOUT", `OpenCode run exceeded ${String(this.options.timeoutMs ?? 1_200_000)}ms`, false, parsed().usage))
      }, this.options.timeoutMs ?? 1_200_000)
      if (typeof timer.unref === "function") timer.unref()
      task.signal.addEventListener("abort", abort, { once: true })
      if (task.signal.aborted) abort()
      child.stdout.setEncoding("utf8")
      child.stderr.setEncoding("utf8")
      child.stdout.on("data", (chunk: string) => { stdout = (stdout + chunk).slice(-200_000) })
      child.stderr.on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-4_000) })
      child.once("error", (error) => {
        if (failure !== undefined) { settle(failure); return }
        settle(new WorkerTaskError("OPENCODE_START_FAILED", error.message, false))
      })
      child.once("exit", (code, signal) => {
        if (settled) return
        if (failure !== undefined) { settle(failure); return }
        const result = parsed()
        if (code === 0 && result.output !== "") { settle(undefined, { output: result.output, ...(result.usage === undefined ? {} : { usage: result.usage }) }); return }
        if (code === 0) { settle(new WorkerTaskError("OPENCODE_EMPTY_RESULT", "OpenCode exited successfully without assistant output", false, result.usage)); return }
        const detail = stderr.trim().slice(-500)
        settle(new WorkerTaskError("OPENCODE_FAILED", `OpenCode exited code=${String(code)} signal=${String(signal)}${detail === "" ? "" : `; stderr: ${detail}`}`, false, result.usage))
      })
    })
  }
}
