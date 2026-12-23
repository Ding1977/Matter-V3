/**
 * Shared ACP client transport for Agent Channel runtimes.
 *
 * A runtime owns one dedicated ACP child per handoff attempt. ACP permission
 * requests may be answered statically or delegated to an asynchronous human
 * decision callback; every failure path is fail-closed and never auto-approves.
 */

import { spawn } from "node:child_process"
import readline from "node:readline"
import type { ChannelUsageInput } from "@matter/agent-channel"
import { WorkerTaskError, type ChannelWorkerRuntime, type WorkerTaskResult, type WorkerTaskContext } from "./index.ts"
import { terminateChildProcess, waitForChildExit } from "./terminate.ts"

export type RuntimePermissionDecision = "approved" | "denied" | "expired" | "canceled"

export interface AcpPermissionOption {
  readonly optionId: string
  readonly kind: string
}

export interface AcpPermissionPrompt {
  /** Stable per-prompt JSON-RPC id from the ACP child. */
  readonly requestId: string
  readonly toolCallId?: string
  readonly toolKind?: string
  readonly toolTitle?: string
  readonly options: readonly AcpPermissionOption[]
}

/** Runtime-specific presentation and classification around the shared ACP v1 protocol. */
export interface AcpRuntimeProfile {
  /** Human-readable runtime name, e.g. DSH or OpenCode. */
  readonly displayName: string
  /** Uppercase code prefix used in error codes and messages, e.g. OPENCODE. */
  readonly codeName: string
  /** Explicit telemetry source attached to every reported usage record. */
  readonly usageSource: string
  /** Error prefix, already including the runtime brand, e.g. DSH_ACP. */
  readonly errorPrefix: string
  /**
   * Optional mapping for runtimes like OpenCode whose ACP server cancels the
   * prompt after a non-approval instead of returning a model tool result.
   */
  readonly rejectedPromptError?: (decision: Exclude<RuntimePermissionDecision, "approved">, usage: ChannelUsageInput | undefined) => WorkerTaskError
}

export interface AcpRuntimeCoreOptions {
  readonly command: string
  readonly spawnArgs: readonly string[]
  readonly cwd: string
  readonly env?: Readonly<Record<string, string>>
  readonly timeoutMs?: number
  readonly startupTimeoutMs?: number
  /** Static answer or asynchronous `ask` delegation; default rejects escalation. */
  readonly permission?: "deny" | "allow-once" | "ask"
  /** Human/deployment decision callback for `permission: "ask"`; must observe expiry/abort and never allow by default. */
  readonly onPermissionRequest?: (task: WorkerTaskContext, prompt: AcpPermissionPrompt, signal: AbortSignal) => Promise<RuntimePermissionDecision>
}

interface Pending {
  readonly resolve: (value: unknown) => void
  readonly reject: (error: Error) => void
  readonly timer: NodeJS.Timeout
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

/** Execute one handoff in one dedicated ACP session through a fixed runtime profile. */
export class AcpRuntimeCore implements ChannelWorkerRuntime {
  constructor(private readonly options: AcpRuntimeCoreOptions, private readonly profile: AcpRuntimeProfile) {}

  async execute(task: WorkerTaskContext): Promise<WorkerTaskResult> {
    if (task.signal.aborted) throw new WorkerTaskError("ABORTED", `${this.profile.codeName} task was cancelled before startup`, false)
    let maxUsedTokens: number | undefined
    const toolCalls = new Set<string>()
    const usage = (): ChannelUsageInput | undefined => {
      if (maxUsedTokens === undefined && toolCalls.size === 0) return undefined
      return {
        ...(maxUsedTokens === undefined ? {} : { tokenUnits: maxUsedTokens }),
        toolCalls: toolCalls.size,
        source: this.profile.usageSource,
      }
    }
    const child = spawn(this.options.command, [...this.options.spawnArgs], {
      cwd: this.options.cwd,
      env: { ...process.env, ...(this.options.env ?? {}) },
      stdio: ["pipe", "pipe", "pipe"],
    })
    const pending = new Map<number, Pending>()
    let nextId = 1
    let sessionId: string | undefined
    const toolLabels = new Map<string, { readonly title?: string; readonly kind?: string }>()
    let assistant = ""
    let stderr = ""
    let exited = false
    let terminalError: Error | undefined
    let rejectedPermission: Exclude<RuntimePermissionDecision, "approved"> | undefined
    // Abort in-flight human permission waits when the child exits or execute unwinds. task.signal remains caller-owned.
    const runtimeController = new AbortController()
    const stopRuntime = (): void => { if (!runtimeController.signal.aborted) runtimeController.abort() }
    const stopOnTaskAbort = (): void => { stopRuntime() }
    let rejectAborted: (error: Error) => void = () => {}
    const abortedDeath = new Promise<never>((_resolve, reject) => { rejectAborted = reject })
    const onTaskAbort = (): void => { rejectAborted(new WorkerTaskError("ABORTED", `${this.profile.codeName} task cancelled`, false)) }
    if (task.signal.aborted) onTaskAbort()
    else task.signal.addEventListener("abort", onTaskAbort, { once: true })
    abortedDeath.catch(() => {})
    if (task.signal.aborted) stopRuntime()
    else task.signal.addEventListener("abort", stopOnTaskAbort, { once: true })

    const rejectAll = (error: Error): void => {
      for (const [id, entry] of pending) {
        clearTimeout(entry.timer)
        pending.delete(id)
        entry.reject(error)
      }
    }
    const send = (value: Message): void => {
      if (exited || !child.stdin.writable) throw new Error(`${this.profile.displayName} ACP process is not running`)
      child.stdin.write(`${JSON.stringify(value)}\n`)
    }
    const request = (method: string, params: Message, timeoutMs: number): Promise<UnknownRecord> => new Promise((resolve, reject) => {
      const id = nextId++
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`${this.profile.displayName} ACP ${method} timed out after ${String(timeoutMs)}ms`))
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
            const toolCallId = update?.["toolCallId"]
            if (typeof toolCallId === "string" && toolCallId !== "") {
              toolCalls.add(toolCallId)
              const previous = toolLabels.get(toolCallId)
              const title = typeof update?.["title"] === "string" && update["title"].trim() !== "" ? update["title"] : previous?.title
              const kind = typeof update?.["kind"] === "string" && update["kind"].trim() !== "" ? update["kind"] : previous?.kind
              if (title !== undefined || kind !== undefined) toolLabels.set(toolCallId, { ...(title === undefined ? {} : { title }), ...(kind === undefined ? {} : { kind }) })
            }
          }
          return
        }
        if (method === "session/request_permission") {
          const params = (message["params"] as Message | undefined) ?? {}
          const rawOptions = (params["options"] as { optionId?: unknown; kind?: unknown }[] | undefined) ?? []
          const options: AcpPermissionOption[] = rawOptions.flatMap(option => typeof option.optionId === "string" && option.optionId !== "" && typeof option.kind === "string" ? [{ optionId: option.optionId, kind: option.kind }] : [])
          const finish = (decision: RuntimePermissionDecision): void => {
            if (exited) return
            if (decision === "canceled" || task.signal.aborted || runtimeController.signal.aborted) {
              rejectedPermission ??= "canceled"
              try { respond(id, { outcome: { outcome: "cancelled" } }) } catch {}
              return
            }
            const allow = decision === "approved"
            if (!allow) rejectedPermission ??= decision
            const choice = options.find(option => option.kind === (allow ? "allow_once" : "reject_once"))
            try { respond(id, choice === undefined ? { outcome: { outcome: "cancelled" } } : { outcome: { outcome: "selected", optionId: choice.optionId } }) } catch {}
          }
          if (this.options.permission === "ask") {
            const callback = this.options.onPermissionRequest
            if (callback === undefined) { finish("denied"); return }
            const tool = (params["toolCall"] as Message | undefined) ?? {}
            const toolCallId = typeof tool["toolCallId"] === "string" && tool["toolCallId"] !== "" ? tool["toolCallId"] : undefined
            const labeled = toolCallId === undefined ? undefined : toolLabels.get(toolCallId)
            const kind = typeof tool["kind"] === "string" && tool["kind"].trim() !== "" ? tool["kind"] : labeled?.kind
            const title = typeof tool["title"] === "string" && tool["title"].trim() !== "" ? tool["title"] : labeled?.title
            const prompt: AcpPermissionPrompt = {
              requestId: String(id ?? "permission"), options,
              ...(toolCallId === undefined ? {} : { toolCallId }),
              ...(kind === undefined ? {} : { toolKind: kind }),
              ...(title === undefined ? {} : { toolTitle: title }),
            }
            try {
              void Promise.resolve(callback(task, prompt, runtimeController.signal)).then(finish, () => finish("denied"))
            } catch { finish("denied") }
            return
          }
          finish(this.options.permission === "allow-once" ? "approved" : "denied")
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
      if (error !== undefined) entry.reject(new Error(`${this.profile.displayName} ACP error ${String(error["message"] ?? "unknown")}`))
      else entry.resolve(message["result"] as UnknownRecord ?? {})
    }
    readline.createInterface({ input: child.stdout, crlfDelay: Infinity }).on("line", onLine)
    child.stderr.setEncoding("utf8")
    child.stderr.on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-2_000) })
    const death = new Promise<never>((_resolve, reject) => {
      child.once("error", (error) => { exited = true; terminalError = error; stopRuntime(); rejectAll(error); reject(error) })
      child.once("exit", (code, signal) => {
        exited = true
        stopRuntime()
        const error = terminalError ?? new Error(`${this.profile.codeName} ACP exited (code=${String(code)}, signal=${String(signal)})`)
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
        abortedDeath,
      ])
      const opened = await Promise.race([
        request("session/new", { cwd: this.options.cwd, mcpServers: [] }, this.options.startupTimeoutMs ?? 120_000),
        death,
        abortedDeath,
      ]) as { sessionId?: unknown }
      if (typeof opened.sessionId !== "string") throw new Error(`${this.profile.displayName} ACP session/new returned no sessionId`)
      sessionId = opened.sessionId
      const response = await Promise.race([
        request("session/prompt", { sessionId, prompt: [{ type: "text", text: task.requestMessage.bodyMd }] }, timeoutMs),
        death,
        abortedDeath,
      ]) as { stopReason?: unknown }
      if (task.signal.aborted) {
        throw new WorkerTaskError("ABORTED", `${this.profile.codeName} task cancelled`, false, usage())
      }
      if (this.profile.rejectedPromptError !== undefined && response.stopReason === "cancelled" && rejectedPermission !== undefined) {
        throw this.profile.rejectedPromptError(rejectedPermission, usage())
      }
      const result = assistant.trim()
      const provider = this.profile.codeName.toLowerCase()
      if (result === "") throw new WorkerTaskError(`${this.profile.codeName}_EMPTY_RESULT`, `${this.profile.codeName} finished without a committed assistant message`, false, usage(), sessionId, provider)
      const reported = usage()
      return { output: result, ...(reported === undefined ? {} : { usage: reported }), sessionId, provider }
    } catch (error: unknown) {
      if (error instanceof WorkerTaskError) {
        if (sessionId !== undefined && error.sessionId === undefined) { error.sessionId = sessionId; error.provider = this.profile.codeName.toLowerCase() }
        throw error
      }
      if (task.signal.aborted) throw new WorkerTaskError("ABORTED", `${this.profile.codeName} task cancelled`, false, usage(), sessionId, this.profile.codeName.toLowerCase())
      const suffix = stderr.trim() === "" ? "" : `; stderr: ${stderr.trim().slice(-500)}`
      throw new WorkerTaskError(`${this.profile.errorPrefix}_FAILED`, `${error instanceof Error ? error.message : String(error)}${suffix}`, false, usage(), sessionId, this.profile.codeName.toLowerCase())
    } finally {
      stopRuntime()
      task.signal.removeEventListener("abort", cancel)
      task.signal.removeEventListener("abort", stopOnTaskAbort)
      task.signal.removeEventListener("abort", onTaskAbort)
      if (sessionId !== undefined && !exited) {
        try { send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } }) } catch {}
      }
      try { child.stdin.end() } catch {}
      if (!(await waitForChildExit(child, 250))) await terminateChildProcess(child, 1_000)
    }
  }
}

interface UnknownRecord { readonly [key: string]: unknown }
