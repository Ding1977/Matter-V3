# @matter/project-controller

## Summary

`ProjectService` 编排项目、里程碑与进展更新的读写和派生 DTO；`ProjectRemoteService` 将其暴露为 `matterProjects` Remote，并映射冲突与缺失错误。

## API Surface

`ProjectService` exposes `list` / `get` / `create` / `update` / `setMembers` / `archive` / `unarchive`, milestone methods `listMilestones` / `getMilestoneForEditor` / `createMilestone` / `updateMilestone` / `updateMilestoneContent` / `deleteMilestone` / `reorderMilestones`, and progress-update methods `listUpdates` / `getUpdateForEditor` / `createUpdate` / `updateUpdate` / `deleteUpdate`; `ProjectRemoteService` binds them to the `matterProjects` Remote namespace and maps a stale revision to `project/conflict` and a missing row to `project/not-found`. Wire shapes carry JSON-safe scalars only: the domain's `props` escape hatch and overview block tree stay off the contract. List/get DTOs join roster ids and derived work-item progress onto the stored project; progress is null when no non-excluded work items exist. Archived projects are hidden from default lists and all edits until `unarchive`; archived projects also reject milestone writes. Milestone DTOs return Markdown, derived progress and done/overdue/open state while serialized blocks cross only `getMilestoneForEditor`; explicit `sortKey` input is a non-negative decimal integer canonicalized to ten digits so automatic appends stay ordered. Stale milestone revisions map to `project-milestone/conflict` and missing ones to `project-milestone/not-found`; conflict details `rev` is the current metadata or content revision the caller must reread. Update DTOs carry Markdown plus the frozen snapshot; blocks cross only `getUpdateForEditor`, and stale/missing reports map to `project-update/conflict` / `project-update/not-found`; body conflicts likewise report the current `contentRev` in `rev`. Project list/get DTOs derive `health`/`healthUpdatedAt` from the newest live update and omit both when never reported.

## Configuration

None. Construct the service with a `MatterDb` and hand the Remote service a caller resolver; the production host mounts it through `/host`. Endpoint writes are mapped by `@matter/auth-host`: create needs `project.create`, metadata/roster/milestone/update writes need `project.write`, archive/unarchive need `project.archive`; all reads need `resource.view`.

## Remote backend

`apply(ctx, config)` defaults to local mode (resolves `matterDb` and mounts `ProjectService`). With `config.remote = { url, tokenEnv? }` it opens no database and mounts `ProjectRemoteBackend` over `@matter/matter-http-client` to the standalone Matter data service, forwarding the same `matterProjects` methods. `./service` and `./errors` subpaths expose the transport-neutral service port and wire failure map.

## Model Experience

#### What the model sees

Nothing from this package directly. Agent tools read and write projects through their own contracts; the MCP `matter_project` surface joins the same roster and progress fields for its list/get/create/update/setMembers/archive/unarchive milestone and progress-update actions; milestone results join derived progress/state and project DTOs join latest health.

#### Token effect

None. It carries no prompt text, tool definition, or model-facing schema.

#### KV Cache effect

None. It emits no request content and does not affect message ordering or cache markers.

## Known Limitations and Deferred Work

- Authorization lives in the gateway/auth-host policy, not in this package; callers passed to the service are trusted.
- List reads are unpaginated and archived rows require an explicit request option; owner-only test callers still use a fixed clock unless injected.
- Wire shapes omit extension fields (`props`); callers that need them read through the domain. Update author/owner checks are domain-level; reminders, reactions and comments are not implemented yet.
