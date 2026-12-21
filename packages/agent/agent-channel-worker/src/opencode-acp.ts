/**
 * OpenCode ACP runtime adapter for Agent Channel workers.
 *
 * `opencode acp` exposes its tool-permission prompts over the standard ACP
 * client channel, unlike `opencode run` which has no human prompt transport.
 * The runtime handles `allow_once`/`reject_once` only; permanent allow-always is
 * never selected. Configure OpenCode's own permission rules to `ask` for tools
 * that require human approval; `permission: "ask"` here wires those prompts to
 * the Matter approval inbox.
 */

import type { ChannelUsageInput } from "@matter/agent-channel"
import { WorkerTaskError, type ChannelWorkerRuntime, type WorkerTaskContext, type WorkerTaskResult } from "./index.ts"
import { AcpRuntimeCore, type AcpPermissionPrompt, type RuntimePermissionDecision } from "./acp-runtime.ts"

export type OpenCodePermissionPrompt = AcpPermissionPrompt

export interface OpenCodeAcpRuntimeOptions {
  /** OpenCode executable that supports the public `acp` subcommand. */
  readonly command: string
  readonly cwd: string
  readonly env?: Readonly<Record<string, string>>
  readonly timeoutMs?: number
  readonly startupTimeoutMs?: number
  /** `ask` delegates prompts to onPermissionRequest; default `deny` rejects them. */
  readonly permission?: "deny" | "ask"
  readonly onPermissionRequest?: (task: WorkerTaskContext, prompt: OpenCodePermissionPrompt, signal: AbortSignal) => Promise<RuntimePermissionDecision>
}

const rejectedError = (decision: Exclude<RuntimePermissionDecision, "approved">, usage: ChannelUsageInput | undefined): WorkerTaskError => {
  const suffix = decision === "expired" ? "expired before a human decision" : decision === "canceled" ? "was canceled before tool execution" : "was denied by the channel owner"
  return new WorkerTaskError(`OPENCODE_PERMISSION_${decision.toUpperCase()}`, `OpenCode runtime permission ${suffix}`, false, usage)
}

/** Execute each Handoff in a fresh `opencode acp` session and route optional prompts to one fail-closed callback. */
export class OpenCodeAcpRuntime implements ChannelWorkerRuntime {
  private readonly core: AcpRuntimeCore

  constructor(options: OpenCodeAcpRuntimeOptions) {
    this.core = new AcpRuntimeCore({
      command: options.command, spawnArgs: ["acp"], cwd: options.cwd,
      ...(options.env === undefined ? {} : { env: options.env }),
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      ...(options.startupTimeoutMs === undefined ? {} : { startupTimeoutMs: options.startupTimeoutMs }),
      permission: options.permission ?? "deny",
      ...(options.onPermissionRequest === undefined ? {} : { onPermissionRequest: options.onPermissionRequest }),
    }, {
      displayName: "OpenCode", codeName: "OPENCODE", usageSource: "opencode-acp:usage_update.used.max+unique.tool_call", errorPrefix: "OPENCODE_ACP", rejectedPromptError: rejectedError,
    })
  }

  execute(task: WorkerTaskContext): Promise<WorkerTaskResult> {
    return this.core.execute(task)
  }
}
