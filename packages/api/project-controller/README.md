# @matter/project-controller

## Summary

`ProjectService` 编排项目、里程碑与进展更新的读写和派生 DTO；`ProjectRemoteService` 将其暴露为 `matterProjects` Remote，并映射冲突与缺失错误。

## API Surface

`ProjectService` exposes `list` / `get` / `create` / `update` / `setMembers` / `archive` / `unarchive` / `trash` / `restore` / `purge` / `listActivity` / `listLinks` / `addLink`, saved-view methods `listViews` / `createView` / `updateView` / `deleteView` / `reorderViews`, milestone methods `listMilestones` / `getMilestoneForEditor` / `createMilestone` / `updateMilestone` / `updateMilestoneContent` / `deleteMilestone` / `reorderMilestones`, and progress-update methods `listUpdates` / `getUpdateForEditor` / `createUpdate` / `updateUpdate` / `deleteUpdate`; `ProjectRemoteService` binds them to the `matterProjects` Remote namespace and maps stale revisions to `project/conflict`, milestone conflicts to `project-milestone/conflict`, update conflicts to `project-update/conflict` and saved-view conflicts to `view/conflict`/`view/not-found`; missing rows map to the matching `not-found`, and writes against a trashed project map to `project/trashed`. Project DTOs include summary/icon/color/updateCadence, `healthStale` when a cadence is overdue, and `deletedAt`; `list` accepts `includeDeleted`; progress is null when no non-excluded work items exist. Archived projects are hidden from default lists and reject metadata, member, milestone, update, saved-view and resource-link writes; trashed projects are hidden from default lists, reject writes with `project/trashed`, and can be read with `includeDeleted` and restored. Milestone DTOs derive `next` for the first open milestone; update DTOs carry the derived diff against the next older live snapshot. Project resource links are manual-only and `matterIssues.list` accepts optional `projectId`/`milestoneId` filters. Project, saved-view and milestone read paths filter team-scoped rows through optional `teamId` team visibility; callers without a workspace role fall back to their actor kind.

## Configuration

None. Construct the service with a `MatterDb` and hand the Remote service a caller resolver; the production host mounts it through `/host`. Endpoint writes are mapped by `@matter/auth-host`: create needs `project.create`, metadata/roster/milestone/update writes need `project.write`, archive/unarchive need `project.archive`; all reads need `resource.view`.

## Remote backend

`apply(ctx, config)` defaults to local mode (resolves `matterDb` and mounts `ProjectService`). With `config.remote = { url, tokenEnv? }` it opens no database and mounts `ProjectRemoteBackend` over `@matter/matter-http-client` to the standalone Matter data service, forwarding the same `matterProjects` methods. `./service` and `./errors` subpaths expose the transport-neutral service port and wire failure map.

## Model Experience

#### What the model sees

Nothing from this package directly. Agent tools read and write projects through their own contracts; the MCP `matter_project` surface joins the same roster, progress and health fields for list/get/create/update/setMembers/archive/unarchive/trash/restore/purge/listActivity/listLinks/addLink/draftUpdate and saved-view, milestone and progress-update actions; milestone results join derived progress/state and project DTOs join latest health and stale state.

#### Token effect

None. It carries no prompt text, tool definition, or model-facing schema.

#### KV Cache effect

None. It emits no request content and does not affect message ordering or cache markers.

## Known Limitations and Deferred Work

- Authorization lives in the gateway/auth-host policy, not in this package; callers passed to the service are trusted.
- List reads are unpaginated; trashed and archived rows require explicit request options; owner-only test callers still use a fixed clock unless injected. Saved views are enabled for project scope only; workspace scope is reserved.
- Wire shapes omit extension fields (`props`); callers that need them read through the domain. Update author/owner checks are domain-level; reminders, reactions and comments are not implemented yet. Resource links support manual creation and listing only.
