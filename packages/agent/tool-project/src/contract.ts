/**
 * Authoring contract for the DSH native `matter_project` tool.
 * @module @matter/tool-project/contract
 */

import type { AuthorizationAction } from "@matter/vocab"

export const PROJECT_TOOL_ACTIONS = ["list", "get", "draftUpdate", "createUpdate"] as const
export type ProjectToolAction = (typeof PROJECT_TOOL_ACTIONS)[number]

export const PROJECT_TOOL_PERMISSIONS: Readonly<Record<ProjectToolAction, AuthorizationAction>> = {
  list: "resource.view",
  get: "resource.view",
  draftUpdate: "resource.view",
  createUpdate: "project.write",
}

export const PROJECT_TOOL_DESCRIPTION =
  "Projects: list/get project summaries with derived progress and health, draft a progress update with citations, or publish one through the authorized write path. Drafts never change health."

export interface ProjectToolParameterSpec {
  readonly key: string
  readonly type: "string" | "integer"
  readonly description: string
  readonly required?: boolean
  readonly enum?: readonly string[]
}

export const PROJECT_TOOL_PARAMETERS: readonly ProjectToolParameterSpec[] = [
  { key: "action", type: "string", enum: PROJECT_TOOL_ACTIONS, required: true, description: "Action to perform." },
  { key: "projectId", type: "string", description: "Project id, e.g. PRJ-1." },
  { key: "requestId", type: "string", description: "Stable idempotency key for createUpdate." },
  { key: "health", type: "string", enum: ["on-track", "at-risk", "off-track"], description: "Reported health for createUpdate." },
  { key: "md", type: "string", description: "Optional update Markdown body for createUpdate." },
]

export function projectToolPermissionOf(action: string): AuthorizationAction {
  return PROJECT_TOOL_PERMISSIONS[action as ProjectToolAction] ?? "resource.view"
}

export function projectToolDshParameters(): Record<string, unknown> {
  const parameters: Record<string, unknown> = {}
  for (const parameter of PROJECT_TOOL_PARAMETERS) {
    const base: Record<string, unknown> = parameter.type === "string"
      ? { type: "string", ...(parameter.enum === undefined ? {} : { enum: [...parameter.enum] }) }
      : { type: "integer" }
    parameters[parameter.key] = {
      ...base,
      description: parameter.description,
      ...(parameter.required === true ? { required: true } : {}),
    }
  }
  return parameters
}
