/**
 * DSH native host entry for Matter issue tools.
 *
 * Registers `matter_issue` with the DSH tool registry so an in-session agent can
 * search, read, create, update fields, update the body, and change status on
 * local Matter work items. Git sync is downstream and asynchronous. The caller id
 * comes from the DSH execution context (`exec.agent.id`), never from model
 * arguments; workspace comes from plugin configuration.
 *
 * @module @matter/tool-issue/host
 */

import type { Context } from "@deepseek-ai/cordis"
import {
  defineTool,
  type ParameterSchemaSpec as PS,
  type ToolDefinition,
  type ToolRunContext,
} from "@deepseek-ai/dsh-tools"
import { decide } from "@matter/authorize"
import type { MatterDb } from "@matter/storage"
import type { MemberRole } from "@matter/vocab"
import {
  ISSUE_TOOL_ACTIONS,
  ISSUE_TOOL_DESCRIPTION,
  issueToolDshParameters,
  issueToolPermissionOf,
  type IssueToolAction,
} from "./contract.ts"
import { normalizeToolIssueFailure, ToolIssueAbortError, ToolIssueError } from "./errors.ts"
import { runIssueAction } from "./operations.ts"

/** Loader label. */
export const name = "matter-tool-issue"

/** Services required before this plugin may mount. */
export const inject = ["matterDb"] as const

/** Deployment configuration for the native Matter tools. */
export interface Config {
  /** Workspace every tool call acts in; defaults to `default`. */
  readonly workspaceId?: string
  /** Fallback actor id when the tool call carries no DSH session id. */
  readonly actorId?: string
  /** Matter role used for decision checks; defaults to owner for local single-user hosts. */
  readonly role?: MemberRole
  /** Clock override for tests. */
  readonly now?: () => number
}

/** Options for building the native tool definition. */
export interface MatterIssueToolOptions {
  /** Open database. */
  readonly db: MatterDb
  /** Workspace the action belongs to. */
  readonly workspaceId: string
  /** Fallback actor id when the tool call carries no session id. */
  readonly actorId?: string
  /** Matter role used for decision checks; defaults to owner for local single-user hosts. */
  readonly role?: MemberRole
  /** Clock override. */
  readonly now?: () => number
}

/** Authored-tool shape kept loose so heterogeneous execute bodies type-check. */
type AuthoredTool = {
  name: string
  description: string
  parameters: PS
  output: {
    schema: { type: "json" }
    render(args: unknown, value: unknown): { type: "text"; text: string }[]
  }
  execute(args: unknown, exec: ToolRunContext): Promise<unknown>
}

/**
 * Build the DSH native `matter_issue` tool definition.
 * @param options - database, workspace, actor fallback and clock.
 * @returns a tool definition ready for `ctx.tools.register`.
 */
export function createMatterIssueTool(options: MatterIssueToolOptions): ToolDefinition {
  const authored = defineTool as unknown as (input: AuthoredTool) => ToolDefinition
  return authored({
    name: "matter_issue",
    description: ISSUE_TOOL_DESCRIPTION,
    parameters: issueToolDshParameters(),
    output: {
      schema: { type: "json" },
      render: (_args, value) => [{ type: "text", text: JSON.stringify(value, null, 2) }],
    },
    execute: async (rawArgs, exec) => {
      if (exec.signal.aborted) throw new ToolIssueAbortError("matter_issue aborted before start")
      const args = rawArgs !== null && typeof rawArgs === "object" ? rawArgs as Record<string, unknown> : {}
      const action = typeof args["action"] === "string" ? args["action"] : ""
      if (!ISSUE_TOOL_ACTIONS.includes(action as IssueToolAction)) {
        throw new ToolIssueError(
          "TOOL_ISSUE_UNKNOWN_ACTION",
          `unknown action for matter_issue: ${action === "" ? "(missing)" : action}`,
        )
      }
      const permission = issueToolPermissionOf(action)
      const role = options.role ?? "owner"
      if (!decide({ role, action: permission }).allowed) {
        throw new ToolIssueError(
          "TOOL_ISSUE_PERMISSION_DENIED",
          `forbidden: role ${role} may not call matter_issue/${action} (${permission})`,
        )
      }
      const sessionId = (exec.agent as { readonly id?: unknown } | undefined)?.id
      const actorId = typeof sessionId === "string" && sessionId.length > 0
        ? `dsh:${sessionId}`
        : options.actorId ?? "agent-tool"
      let result: unknown
      try {
        result = runIssueAction({
          db: options.db,
          workspaceId: options.workspaceId,
          actor: { kind: "service", actorId, workspaceId: options.workspaceId },
          ...(options.now === undefined ? {} : { now: options.now }),
        }, action, args)
      } catch (error) {
        throw normalizeToolIssueFailure(error)
      }
      if (exec.signal.aborted) throw new ToolIssueAbortError("matter_issue aborted")
      return result
    },
  })
}

/** Minimal DSH tools registry surface needed by this plugin. */
interface ToolRegistryLike {
  register(definition: ToolDefinition): unknown
}

/**
 * Publish the native Matter issue tool through the DSH tools service.
 * @param ctx - owning Cordis context carrying `matterDb`.
 * @param config - workspace, actor fallback, and clock.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const db = ctx.get("matterDb") as MatterDb
  const definition = createMatterIssueTool({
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
    }, "matter-tool-issue: issue tool")
  })
}
