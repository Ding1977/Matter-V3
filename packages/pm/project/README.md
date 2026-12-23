# @matter/project

## Summary

`@matter/project` 拥有项目、里程碑与进展更新的领域真相：固定工作流状态、正交归档与回收站、独立修订、派生进度/状态/健康度及不可变进度快照。

## Domain Surface

Owns the project domain: readable `PRJ-<n>` ids, a per-workspace key, workflow status (`planned`, `active`, `paused`, `completed`, `canceled`), priority, lead, flat labels, summary, icon, color, update cadence, plan dates with granularity, roster, orthogonal archive and trash (`trashProject` / `restoreProject` / `purgeProject`), revision-checked updates and idempotent creation. Creating a project also creates its empty Matter overview document in the same transaction and returns its `DOC-<n>` pointer; the overview body stays owned by `@matter/document` under its own `contentRev`, so renaming a project never blocks editing its overview. Entering `active` without a start date auto-fills the current civil day (`autoStart`) without overwriting a planned date. Project milestones (`MIL-<n>`) are project-owned, day-target checkpoints with blocks description revisions, manual reorder and soft delete; their progress and `done/overdue/next/open` state are derived from live `ISS-<n>` work items linked by `issue.milestoneId` (`next` is the first open milestone in manual order). Project progress updates (`PUP-<n>`) are append-oriented health reports with blocks body revisions; each publication freezes a progress snapshot, edits never recalculate it, and `summarizeUpdateDiff` derives the change from the adjacent live snapshot while `healthStale` derives whether the configured cadence is overdue. Project progress is derived from live work items on read, never stored on the project row. Projects carry an optional `teamId` validated through `@matter/team`; read paths filter team-scoped projects by team visibility. Project external resource links live in the shared `external_link` table as `provider=manual, kind=link` and never grant remote visibility.

## Configuration

None. Call `createProject` / `updateProject` / `setProjectMembers` / `archiveProject` / `unarchiveProject` / `trashProject` / `restoreProject` / `purgeProject` / `getProject` / `listProjects` / `getProjectProgress` / `listProjectMembers` with a `MatterDb` and an `ActorContext`; progress-update operations are `createProjectUpdate` / `getProjectUpdate` / `listProjectUpdates` / `getLatestProjectUpdate` / `updateProjectUpdate` / `deleteProjectUpdate` with pure `summarizeUpdateDiff` and `healthStale`, and milestone operations are `createProjectMilestone` / `getProjectMilestone` / `listProjectMilestones` / `updateProjectMilestone` / `updateProjectMilestoneContent` / `deleteProjectMilestone` / `reorderProjectMilestones` / `getProjectMilestoneProgress` with pure `summarizeMilestoneIssues` and `milestoneState`. `createProject` takes a `requestId` and returns `{ project, replayed }`; metadata, roster and archive writes take `baseRev` and fail with `storage/conflict` when the row moved on. `listProjects` hides archived rows by default and accepts `{ includeArchived: true }`. Every function accepts an optional `now` clock. `createProjectMilestone` defaults its order key to the current tail plus 1000 in ten-digit form; an explicit `sortKey` must be a non-negative decimal integer with at most 10 digits and is canonicalized to the same width. `summarizeIssues` is the pure progress classifier shared with snapshots and tests.

## Model Experience

#### What the model sees

Project titles, keys, statuses, priorities, lead ids, labels, plan dates, roster, archive flag and derived progress, plus project milestones with derived state/progress and project updates with their frozen snapshots and derived latest health when a tool returns them; legacy `issue.milestone` text is a read-only marker and canonical writes use `issue.milestoneId`. The tool contracts own that projection and the overview body is read through the document port.

#### Token effect

None. The package carries no prompt text or tool definition.

#### KV Cache effect

None. It emits no request content and does not affect message ordering or cache markers.

## Known Limitations and Deferred Work

- Archive is reversible and orthogonal to workflow status; trash/restore/purge hides a project from default lists and rejects writes while trashed (mapped as `project/trashed` on the wire); purge refuses while work items or non-overview documents still reference it (overview, milestones and updates are soft-deleted and saved views plus external links are removed on purge). Legacy pre-v10 `status = archived` rows keep their raw status until restored with an explicit new status.
- Workflow statuses are the fixed shared vocabulary; custom per-team or per-workspace project statuses are not configurable yet.
- Roster membership is an audience with no per-project authorization; only seeded workspace members can be added, with an owner-only database without member rows accepting local ids.
- Plan dates normalize coarse periods to their first civil day; there is no dependency graph, automatic timeline shift or forecast.
- Deleting a milestone clears references from live work items; there is no milestone restore flow and historical issue audit rows keep the old milestone id.
- Update reminders/notifications, comments/reactions and GitHub Projects links are later slices; no `health` value is reported until a real project update exists, and `healthStale` only derives after a live update when a cadence is configured. Update edits/deletes are limited to the author or deployment owner; no notification/comment integration yet.
- Resource links are manual `external_link` rows only; no remote visibility grant, sync or delete action is implemented.
- Cycle and module grouping is not part of the project domain.
