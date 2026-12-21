/**
 * `@matter/tool-project` — shared `matter_project` tool contract, operations and
 * the DSH native host adapter.
 * @module @matter/tool-project
 */

export {
  PROJECT_TOOL_ACTIONS,
  PROJECT_TOOL_DESCRIPTION,
  PROJECT_TOOL_PARAMETERS,
  PROJECT_TOOL_PERMISSIONS,
  projectToolDshParameters,
  projectToolPermissionOf,
  type ProjectToolAction,
  type ProjectToolParameterSpec,
} from "./contract.ts"
export {
  runProjectAction,
  type ProjectOperationContext,
  type ProjectToolArgs,
} from "./operations.ts"
