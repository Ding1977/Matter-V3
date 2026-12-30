# @matter/tool-issue

## Summary

Shared `matter_issue` tool contract, local-first work-item operations, and the DSH native host adapter. It is the single owner of actions, parameter schemas, permission mapping, model-facing summaries, and the Cordis `tools` registration used by in-session agents.

## Use this package

```ts
import { runIssueAction } from "@matter/tool-issue"
import { createMatterIssueTool } from "@matter/tool-issue/host"

const value = runIssueAction({ db, workspaceId: "WS-1", actor }, "list", { action: "list" })
const definition = createMatterIssueTool({ db, workspaceId: "WS-1", role: "owner" })
```

An in-session DSH host mounts the Cordis plugin entry:

```yaml
- insert:
    - id: matter-tool-issue
      name: "@matter/tool-issue/host"
      config:
        workspaceId: default
```

`role` defaults to `owner` for local single-user hosts; every action must pass the shared permission map through `decide` before it reaches the work-item domain. Tool calls write local SQLite and outbox first; GitHub mirroring is asynchronous.

## Understand the implementation

`contract.ts` is the only authoring table for `ISSUE_TOOL_PARAMETERS` and `ISSUE_TOOL_PERMISSIONS`. `issueToolMcpSchema()` projects it to raw JSON Schema for the MCP adapter; `issueToolDshParameters()` projects the same table to the DSH `defineTool` DSL. `operations.ts` validates flat tool arguments with no SQL or transport and delegates to `@matter/issue` domain functions; `errors.ts` stays free of DSH imports so the standalone data service can share it. `host.ts` imports the DSH tool/error packages, resolves the session actor from `exec.agent.id` (`dsh:<sessionId>`), workspace/role from plugin config, enforces `decide`, and registers the native tool with `ctx.tools`. Expected failures stay routable in `tool/result`: manual argument checks use `ToolArgsError` (`INVALID_ARGS`), unknown actions and denied roles use `ToolIssueError` (`TOOL_ISSUE_UNKNOWN_ACTION` / `TOOL_ISSUE_PERMISSION_DENIED`), and cancellation uses `AbortError` (`ABORTED`). Domain failures from another `dsh-error` instance are normalized at the host boundary as `ToolIssueNormalizedError`, preserving their `name`, `code`, and `cause`. `host.ts` resolves the session actor from `exec.agent.id` (`dsh:<sessionId>`), workspace/role from plugin config, enforces `decide`, and registers the native tool with `ctx.tools`. Expected failures stay routable in `tool/result`: manual argument checks use `ToolArgsError` (`INVALID_ARGS`), unknown actions and denied roles use `ToolIssueError` (`TOOL_ISSUE_UNKNOWN_ACTION` / `TOOL_ISSUE_PERMISSION_DENIED`), and cancellation uses `AbortError` (`ABORTED`). Domain failures from another `dsh-error` instance are normalized at the host boundary as `ToolIssueNormalizedError`, preserving their `name`, `code`, and `cause`.

`matter_issue/list` accepts the shared `projectId`, `milestoneId`, `status`, `query`, `limit`, `assigneeId`, and `ids` filters. `assigneeId` narrows to an assigned member id; `ids` fetches a bounded batch in one call and keeps stable creation order. Both filters apply on top of role/team visibility, and the adapter never expands the returned field set.

## Model Experience

#### What the model sees

The `matter_issue` tool name, description, and parameter schema derived from `contract.ts`; results are the summary/detail objects from `runIssueAction`, never raw storage rows or block trees.

#### Token effect

Fixed schema cost for one tool, plus result JSON proportional to the returned issue summaries.

#### KV Cache effect

No prompt prefix is stored; schema changes invalidate cache from the tool declaration as with any tool registration change.

## Known Limitations and Deferred Work

- The native actor is still recorded as `service / dsh:<sessionId>` and has not yet been mapped to a Matter member; `role` comes from plugin configuration.
- The package owns only `matter_issue`; document, session, todo, and webhook tools are future slices.
- The tool contract's GitHub alignment leaves `kind`, `milestone`, `startDate`, and `parentId` outside label projection; those are tracked in the field matrix.
