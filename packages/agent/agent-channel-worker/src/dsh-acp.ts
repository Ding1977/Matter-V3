/**
 * DSH ACP runtime adapter for Agent Channel workers.
 *
 * One handoff runs in a dedicated `dsh --profile acp` child; the worker never
 * drives the user's interactive DSH Desktop session. The adapter is deliberately
 * conservative: unknown/transport failures are not marked retryable because a
 * prompt may already have produced side effects.
 */

import { spawn } from "node:child_process"
import readline from "node:readline"
import type { ChannelUsageInput } from "@matter/agent-channel"
import { WorkerTaskError, type ChannelWorkerRuntime, type WorkerTaskResult, type WorkerTaskContext } from "./index.ts"

export interface DshAcpRuntimeOptions {
  readonly command: string
  readonly profile?: string
  readonly cwd: string
  readonly env?: Readonly<Record<string, string>>
  readonly timeoutMs?: number
  readonly startupTimeoutMs?: number
  /** One-shot permission answer for worker tool calls; default rejects escalation. */
  readonly permission?: "deny" | "allow-once"
}

interface Pending {
  readonly resolve: (value: unknown) => void
  readonly reject: (error: Error) => void
  readonly timer: NodeJS.Timeout
}

interface RpcResult {
  readonly text?: string
}

type Message = Record<string, unknown>

function textOf(content: unknown): string {
  if (typeof content === "string") return content
  if (Array.isArray(content)) return content.map(textOf).join("")
  if (content !== null && typeof content === "object" && typeof (content as Record<string, unknown>)["text"] === "string") {
    return (content as Record<string, unknown>)["text"] as string
  }
  return ""
}

/** Runtime that executes one handoff as one dedicated DSH ACP session. */
export class DshAcpRuntime implements ChannelWorkerRuntime {
  constructor(private readonly options: DshAcpRuntimeOptions) {}

  async execute(task: WorkerTaskContext): Promise<WorkerTaskResult> {
    if (task.signal.aborted) throw new WorkerTaskError("ABORTED", "worker task was cancelled before DSH started", false)
    let maxUsedTokens: number | undefined
    const toolCalls = new Set<string>()
    const usage = (): ChannelUsageInput | undefined => {
      if (maxUsedTokens === undefined && toolCalls.size === 0) return undefined
      return {
        ...(maxUsedTokens === undefined ? {} : { tokenUnits: maxUsedTokens }),
        toolCalls: toolCalls.size,
        source: "dsh-acp:usage_update.used.max+unique.tool_call",
      }
    }
    const child = spawn(this.options.command, ["--profile", this.options.profile ?? "acp"], {
      cwd: this.options.cwd,
      env: { ...process.env, ...(this.options.env ?? {}) },
      stdio: ["pipe", "pipe", "pipe"],
    })
    const pending = new Map<number, Pending>()
    let nextId = 1
    let sessionId: string | undefined
    let assistant = ""
    let stderr = ""
    let exited = false
    let terminalError: Error | undefined

    const rejectAll = (error: Error): void => {
      for (const [id, entry] of pending) {
        clearTimeout(entry.timer)
        pending.delete(id)
        entry.reject(error)
      }
    }
    const send = (value: Message): void => {
      if (exited || !child.stdin.writable) throw new Error("DSH ACP process is not running")
      child.stdin.write(`${JSON.stringify(value)}\n`)
    }
    const request = (method: string, params: Message, timeoutMs: number): Promise<UnknownRecord> => new Promise((resolve, reject) => {
      const id = nextId++
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`DSH ACP ${method} timed out after ${String(timeoutMs)}ms`))
      }, timeoutMs)
      pending.set(id, { resolve: value => resolve(value as UnknownRecord), reject, timer })
      try { send({ jsonrpc: "2.0", id, method, params }) } catch (error) {
        clearTimeout(timer)
        pending.delete(id)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
    const respond = (id: unknown, result: unknown): void => {
      if (id !== undefined) send({ jsonrpc: "2.0", id, result })
    }
    const onLine = (line: string): void => {
      if (line.trim() === "") return
      let message: Message
      try { message = JSON.parse(line) as Message } catch { return }
      const id = message["id"]
      const method = message["method"]
      if (typeof method === "string") {
        if (method === "session/update") {
          const update = (message["params"] as Message | undefined)?.["update"] as Message | undefined
          const updateType = update?.["sessionUpdate"]
          if (updateType === "agent_message_chunk") assistant += textOf(update?.["content"])
          else if (updateType === "usage_update") {
            const used = update?.["used"]
            if (typeof used === "number" && Number.isFinite(used) && used >= 0) maxUsedTokens = Math.max(maxUsedTokens ?? 0, Math.floor(used))
          } else if (updateType === "tool_call" || updateType === "tool_call_update") {
            const id = update?.["toolCallId"]
            if (typeof id === "string" && id !== "") toolCalls.add(id)
          }
          return
        }
        if (method === "session/request_permission") {
          const options = ((message["params"] as Message | undefined)?.["options"] as { optionId?: string; kind?: string }[] | undefined) ?? []
          const allow = this.options.permission === "allow-once"
          const choice = options.find(option => option.kind === (allow ? "allow_once" : "reject_once"))
          respond(id, choice === undefined
            ? { outcome: { outcome: "cancelled" } }
            : { outcome: { outcome: "selected", optionId: choice.optionId } })
          return
        }
        respond(id, undefined)
        return
      }
      if (typeof id !== "number") return
      const entry = pending.get(id)
      if (entry === undefined) return
      pending.delete(id)
      clearTimeout(entry.timer)
      const error = message["error"] as Message | undefined
      if (error !== undefined) entry.reject(new Error(`DSH ACP error ${String(error["message"] ?? "unknown")}`))
      else entry.resolve(message["result"] as RpcResult ?? {})
    }
    readline.createInterface({ input: child.stdout, crlfDelay: Infinity }).on("line", onLine)
    child.stderr.setEncoding("utf8")
    child.stderr.on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-2_000) })
    const death = new Promise<never>((_resolve, reject) => {
      child.once("error", (error) => { exited = true; terminalError = error; rejectAll(error); reject(error) })
      child.once("exit", (code, signal) => {
        exited = true
        const error = terminalError ?? new Error(`DSH ACP exited (code=${String(code)}, signal=${String(signal)})`)
        rejectAll(error)
        reject(error)
      })
    })
    death.catch(() => {})
    const timeoutMs = this.options.timeoutMs ?? 1_200_000
    const cancel = (): void => {
      if (sessionId !== undefined) {
        try { send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } }) } catch {}
      }
    }
    task.signal.addEventListener("abort", cancel, { once: true })
    try {
      await Promise.race([
        request("initialize", {
          protocolVersion: 1,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
          clientInfo: { name: "matter-agent-channel-worker", version: "0.0.0" },
        }, this.options.startupTimeoutMs ?? 120_000),
        death,
      ])
      const opened = await Promise.race([
        request("session/new", { cwd: this.options.cwd, mcpServers: [] }, this.options.startupTimeoutMs ?? 120_000),
        death,
      ]) as { sessionId?: unknown }
      if (typeof opened.sessionId !== "string") throw new Error("DSH ACP session/new returned no sessionId")
      sessionId = opened.sessionId
      const response = await Promise.race([
        request("session/prompt", { sessionId, prompt: [{ type: "text", text: task.requestMessage.bodyMd }] }, timeoutMs),
        death,
      ]) as { stopReason?: unknown }
      if (response.stopReason === "cancelled" && task.signal.aborted) {
        throw new WorkerTaskError("ABORTED", "DSH task cancelled", false, usage())
      }
      const result = assistant.trim()
      if (result === "") throw new WorkerTaskError("DSH_EMPTY_RESULT", "DSH finished without a committed assistant message", false, usage())
      const reported = usage()
      return { output: result, ...(reported === undefined ? {} : { usage: reported }) }
    } catch (error: unknown) {
      if (error instanceof WorkerTaskError) throw error
      if (task.signal.aborted) throw new WorkerTaskError("ABORTED", "DSH task cancelled", false, usage())
      const suffix = stderr.trim() === "" ? "" : `; stderr: ${stderr.trim().slice(-500)}`
      throw new WorkerTaskError("DSH_ACP_FAILED", `${error instanceof Error ? error.message : String(error)}${suffix}`, false, usage())
    } finally {
      task.signal.removeEventListener("abort", cancel)
      if (sessionId !== undefined && !exited) {
        try { send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } }) } catch {}
      }
      try { child.stdin.end() } catch {}
      await new Promise<void>(resolve => {
        if (exited || child.exitCode !== null) { resolve(); return }
        const timer = setTimeout(() => { try { child.kill("SIGTERM") } catch {}; resolve() }, 2_000)
        child.once("exit", () => { clearTimeout(timer); resolve() })
      })
    }
  }
}

interface UnknownRecord { readonly [key: string]: unknown }
