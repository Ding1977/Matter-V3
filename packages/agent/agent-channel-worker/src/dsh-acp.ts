/** DSH ACP runtime adapter for Agent Channel workers. */

import type { ChannelWorkerRuntime, WorkerTaskContext, WorkerTaskResult } from "./index.ts"
import { AcpRuntimeCore, type AcpPermissionOption, type AcpPermissionPrompt, type RuntimePermissionDecision } from "./acp-runtime.ts"

export type { RuntimePermissionDecision } from "./acp-runtime.ts"
export type DshPermissionOption = AcpPermissionOption
export type DshPermissionPrompt = AcpPermissionPrompt

export interface DshAcpRuntimeOptions {
  readonly command: string
  readonly profile?: string
  readonly cwd: string
  readonly env?: Readonly<Record<string, string>>
  readonly timeoutMs?: number
  readonly startupTimeoutMs?: number
  /** One-shot permission answer for worker tool calls; default rejects escalation. `ask` delegates every prompt to onPermissionRequest and fails closed when absent/errored. */
  readonly permission?: "deny" | "allow-once" | "ask"
  /** Human-in-the-loop decision callback for `permission: "ask"`; it must observe expiry/abort and never returns allow by default. */
  readonly onPermissionRequest?: (task: WorkerTaskContext, prompt: DshPermissionPrompt, signal: AbortSignal) => Promise<RuntimePermissionDecision>
}

/**
 * Execute each Handoff in its own `dsh --profile acp` child. A denied or
 * unavailable permission becomes an ACP tool rejection that the model sees as
 * an ordinary refused tool result; unexpected transport/process failures stay
 * non-retryable because side effects may already exist.
 */
export class DshAcpRuntime implements ChannelWorkerRuntime {
  private readonly core: AcpRuntimeCore

  constructor(options: DshAcpRuntimeOptions) {
    this.core = new AcpRuntimeCore({
      command: options.command, spawnArgs: ["--profile", options.profile ?? "acp"], cwd: options.cwd,
      ...(options.env === undefined ? {} : { env: options.env }),
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      ...(options.startupTimeoutMs === undefined ? {} : { startupTimeoutMs: options.startupTimeoutMs }),
      ...(options.permission === undefined ? {} : { permission: options.permission }),
      ...(options.onPermissionRequest === undefined ? {} : { onPermissionRequest: options.onPermissionRequest }),
    }, {
      displayName: "DSH", codeName: "DSH", usageSource: "dsh-acp:usage_update.used.max+unique.tool_call", errorPrefix: "DSH_ACP",
    })
  }

  execute(task: WorkerTaskContext): Promise<WorkerTaskResult> {
    return this.core.execute(task)
  }
}
