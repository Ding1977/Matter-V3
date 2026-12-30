/**
 * Single authoring contract for the `matter_issue` tool. Both adapters derive
 * their model-facing schema from this table:
 * - MCP (`tools.ts`) projects it to JSON Schema;
 * - DSH native (`host.ts`) projects it to the `defineTool` parameter DSL.
 * Action permissions and required fields live here once so drift is a test
 * failure, not a runtime surprise.
 *
 * @module @matter/tool-issue/contract
 */

import type { AuthorizationAction } from "@matter/vocab"
import { ISSUE_PRIORITIES, ISSUE_STATUSES, ISSUE_TYPES } from "@matter/vocab"
import type {
  ArrayValueSchemaSpec,
  IntegerValueSchemaSpec,
  OneOfValueSchemaSpec,
  ParameterSchemaSpec as PS,
  StringValueSchemaSpec,
  ValueSchemaSpec as VS,
} from "@deepseek-ai/dsh-tools"

/** Actions exposed by the `matter_issue` tool. */
export const ISSUE_TOOL_ACTIONS = [
  "list",
  "get",
  "create",
  "update",
  "updateContent",
  "status",
] as const

/** One `matter_issue` action. */
export type IssueToolAction = (typeof ISSUE_TOOL_ACTIONS)[number]

/** Authorization required for each action; shared by MCP and DSH native. */
export const ISSUE_TOOL_PERMISSIONS: Readonly<Record<IssueToolAction, AuthorizationAction>> = {
  list: "resource.view",
  get: "resource.view",
  create: "issue.write",
  update: "issue.write",
  updateContent: "issue.write",
  status: "issue.write",
}

/** Primitive description kinds exported by the shared contract. */
export type IssueToolParameterType = "string" | "integer" | "stringArray"

/** One model-facing parameter definition. */
export interface IssueToolParameterSpec {
  readonly key: string
  readonly type: IssueToolParameterType
  readonly description: string
  readonly required?: boolean
  /** Allowed values for an enum-constrained string. */
  readonly enum?: readonly string[]
  /** Whether `null` is accepted, for example to clear an update field. */
  readonly nullable?: boolean
}

/** Single parameter and permission contract for `matter_issue`. */
export const ISSUE_TOOL_PARAMETERS: readonly IssueToolParameterSpec[] = [
  { key: "action", type: "string", enum: ISSUE_TOOL_ACTIONS, required: true, description: "Action to perform." },
  { key: "issueId", type: "string", description: "Work-item id, e.g. ISS-1." },
  { key: "requestId", type: "string", description: "Stable idempotency key for create; derive it per logical intent and reuse on retry." },
  { key: "title", type: "string", description: "Work-item title (create/update)." },
  { key: "issueType", type: "string", enum: ISSUE_TYPES, description: "Work-item type (create/update)." },
  { key: "status", type: "string", enum: ISSUE_STATUSES, description: "Status for create/status actions." },
  { key: "priority", type: "string", enum: ISSUE_PRIORITIES, nullable: true, description: "Priority p0-p3 or none; null clears it on update." },
  { key: "kind", type: "string", nullable: true, description: "Kind value; null clears it on update." },
  { key: "projectId", type: "string", nullable: true, description: "Project id; null clears it on update." },
  { key: "parentId", type: "string", nullable: true, description: "Parent work-item id; null clears it on update." },
  { key: "milestone", type: "string", nullable: true, description: "Milestone; null clears it on update." },
  { key: "milestoneId", type: "string", description: "Project-owned milestone id; also filters list." },
  { key: "startDate", type: "string", nullable: true, description: "Start date as ISO date; null clears it on update." },
  { key: "dueDate", type: "string", nullable: true, description: "Due date as ISO date; null clears it on update." },
  { key: "areas", type: "stringArray", description: "Area values." },
  { key: "labels", type: "stringArray", description: "Free labels." },
  { key: "assignees", type: "stringArray", description: "Assignee member ids." },
  { key: "assigneeId", type: "string", description: "Filter list to work items assigned to this member id." },
  { key: "ids", type: "stringArray", description: "Fetch a bounded batch of work items by id." },
  { key: "md", type: "string", description: "Body Markdown for create/updateContent." },
  { key: "baseRev", type: "integer", description: "Metadata revision for update/status." },
  { key: "baseContentRev", type: "integer", description: "Content revision for updateContent." },
  { key: "noDeliverableReason", type: "string", description: "Reason for closing without a deliverable; used by status=done." },
  { key: "query", type: "string", description: "Case-insensitive title/id search filter for list." },
  { key: "limit", type: "integer", description: "Maximum rows for list." },
]

/** Tool description shared by both adapters. */
export const ISSUE_TOOL_DESCRIPTION =
  "Work items: search/list, read, create, update fields, update the body, or change status. "
  + "Writes go to local Matter first and GitHub mirroring is asynchronous. "
  + "List supports project, status, assignee and text filters; pass ids to fetch a batch without N+1 calls. "
  + "Use list first to avoid duplicates, and call create only when the user explicitly asks to record or confirm a requirement. "
  + "Pass a stable requestId per logical intent (retrying with it returns the first work item), put source references as literal keys in md, and assign with assignees."

/**
 * Project the shared parameters to MCP JSON Schema.
 * @returns object schema with properties and required keys.
 */
export function issueToolMcpSchema(): {
  readonly type: "object"
  readonly properties: Record<string, Record<string, unknown>>
  readonly required: readonly string[]
} {
  const properties: Record<string, Record<string, unknown>> = {}
  for (const parameter of ISSUE_TOOL_PARAMETERS) {
    const base: Record<string, unknown> = parameter.type === "string"
      ? { type: "string", ...(parameter.enum === undefined ? {} : { enum: [...parameter.enum] }) }
      : parameter.type === "integer"
        ? { type: "integer" }
        : { type: "array", items: { type: "string" } }
    properties[parameter.key] = {
      ...(parameter.nullable === true
        ? { oneOf: [base, { type: "null" }] }
        : base),
      description: parameter.description,
    }
  }
  return {
    type: "object",
    properties,
    required: ISSUE_TOOL_PARAMETERS.filter((parameter) => parameter.required === true).map((parameter) => parameter.key),
  }
}

/** Build the DSH `defineTool` value schema for one contract parameter. */
function dshValueOf(parameter: IssueToolParameterSpec): VS {
  let base: VS
  if (parameter.type === "string") {
    const string: StringValueSchemaSpec = {
      type: "string",
      ...(parameter.enum === undefined ? {} : { enum: [...parameter.enum] }),
    }
    base = string
  } else if (parameter.type === "integer") {
    const integer: IntegerValueSchemaSpec = { type: "integer" }
    base = integer
  } else {
    const array: ArrayValueSchemaSpec = { type: "array", items: { type: "string" } }
    base = array
  }
  if (parameter.nullable === true) {
    const nullable: OneOfValueSchemaSpec = { oneOf: [base, { type: "null" }] }
    return nullable
  }
  return base
}

/**
 * Project the shared parameters to the DSH `defineTool` parameter DSL.
 * @returns parameter map passed to `defineTool`.
 */
export function issueToolDshParameters(): PS {
  const parameters: Record<string, VS & { readonly required?: true }> = {}
  for (const parameter of ISSUE_TOOL_PARAMETERS) {
    const value = dshValueOf(parameter) as VS & { description?: string }
    parameters[parameter.key] = {
      ...value,
      description: parameter.description,
      ...(parameter.required === true ? { required: true } : {}),
    }
  }
  return parameters as PS
}

/**
 * Permission needed by one action; unknown actions fall back to the read gate
 * and are then rejected as unknown before touching a domain function.
 * @param action - requested action.
 * @returns authorization action.
 */
export function issueToolPermissionOf(action: string): AuthorizationAction {
  return ISSUE_TOOL_PERMISSIONS[action as IssueToolAction] ?? "resource.view"
}
