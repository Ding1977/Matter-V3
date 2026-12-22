/**
 * DSH native host entry for the `matter_project` tool.
 * @module @matter/tool-project/host
 */

import type { Context } from "@deepseek-ai/cordis"
import { HarnessError } from "@deepseek-ai/dsh-error"
import {
  defineTool,
  TOOL_ABORTED,
  type ParameterSchemaSpec as PS,
  type ToolDefinition,
  type ToolRunContext,
} from "@deepseek-ai/dsh-tools"
import { decide } from "@matter/authorize"
import type { MatterDb } from "@matter/storage"
import type { MemberRole } from "@matter/vocab"
import {
  PROJECT_TOOL_ACTIONS,
  PROJECT_TOOL_DESCRIPTION,
  projectToolDshParameters,
  projectToolPermissionOf,
  type ProjectToolAction,
} from "./contract.ts"
import { runProjectAction } from "./operations.ts"

export const name = "matter-tool-project"
export const inject = ["matterDb"] as const

export interface Config {
  readonly workspaceId?: string
  readonly actorId?: string
  readonly role?: MemberRole
  readonly now?: () => number
}

export interface MatterProjectToolOptions {
  readonly db: MatterDb
  readonly workspaceId: string
  readonly actorId?: string
  readonly role?: MemberRole
  readonly now?: () => number
}

class ToolProjectError extends HarnessError {
  constructor(readonly code: string, message: string, options?: ErrorOptions) {
    super(message, code, options)
    this.name = "ToolProjectError"
  }
}

class ToolProjectAbortError extends HarnessError {
  override readonly code: typeof TOOL_ABORTED = TOOL_ABORTED
  constructor(message: string) {
    super(message, TOOL_ABORTED)
    this.name = "AbortError"
  }
}

type AuthoredTool = {
  name: string
  description: string
  parameters: PS
  output: { schema: { type: "json" }; render(args: unknown, value: unknown): { type: "text"; text: string }[] }
  execute(args: unknown, exec: ToolRunContext): Promise<unknown>
}

/** Build the native `matter_project` tool definition. */
export function createMatterProjectTool(options: MatterProjectToolOptions): ToolDefinition {
  const authored = defineTool as unknown as (input: AuthoredTool) => ToolDefinition
  return authored({
    name: "matter_project",
    description: PROJECT_TOOL_DESCRIPTION,
    parameters: projectToolDshParameters() as PS,
    output: {
      schema: { type: "json" },
      render: (_args, value) => [{ type: "text", text: JSON.stringify(value, null, 2) }],
    },
    execute: async (rawArgs, exec) => {
      if (exec.signal.aborted) throw new ToolProjectAbortError("matter_project aborted before start")
      const args = rawArgs !== null && typeof rawArgs === "object" ? rawArgs as Record<string, unknown> : {}
      const action = typeof args["action"] === "string" ? args["action"] : ""
      if (!PROJECT_TOOL_ACTIONS.includes(action as ProjectToolAction)) {
        throw new ToolProjectError("TOOL_PROJECT_UNKNOWN_ACTION", `unknown action for matter_project: ${action === "" ? "(missing)" : action}`)
      }
      const permission = projectToolPermissionOf(action)
      const role = options.role ?? "owner"
      if (!decide({ role, action: permission }).allowed) {
        const message = `forbidden: role ${role} may not call matter_project/${action} (${permission})`
        throw new ToolProjectError("TOOL_PROJECT_PERMISSION_DENIED", message)
      }
      const sessionId = (exec.agent as { readonly id?: unknown } | undefined)?.id
      const actorId = typeof sessionId === "string" && sessionId.length > 0
        ? `dsh:${sessionId}`
        : options.actorId ?? "agent-tool"
      let result: unknown
      try {
        result = runProjectAction({
          db: options.db,
          workspaceId: options.workspaceId,
          actor: { kind: "service", actorId, workspaceId: options.workspaceId },
          ...(options.now === undefined ? {} : { now: options.now }),
        }, action, args)
      } catch (error) {
        if (error instanceof HarnessError) throw error
        if (error instanceof Error) {
          const candidate = error as Error & { code?: unknown; name?: unknown }
          const code = typeof candidate.code === "string" ? candidate.code : "TOOL_PROJECT_FAILED"
          throw new ToolProjectError(code, error.message, { cause: error })
        }
        throw error
      }
      if (exec.signal.aborted) throw new ToolProjectAbortError("matter_project aborted")
      return result
    },
  })
}

interface ToolRegistryLike {
  register(definition: ToolDefinition): unknown
}

export function apply(ctx: Context, config: Config = {}): void {
  const db = ctx.get("matterDb") as MatterDb
  const definition = createMatterProjectTool({
    db,
    workspaceId: config.workspaceId ?? "default",
    ...(config.actorId === undefined ? {} : { actorId: config.actorId }),
    ...(config.role === undefined ? {} : { role: config.role }),
    ...(config.now === undefined ? {} : { now: config.now }),
  })
  ctx.inject(["tools"], (scope) => {
    const registry = scope.get("tools") as ToolRegistryLike | undefined
    if (registry === undefined || typeof registry.register !== "function") return
    scope.effect(() => {
      const off = registry.register(definition)
      return typeof off === "function" ? off as () => void : () => undefined
    }, "matter-tool-project: project tool")
  })
}
