# @matter/issue

## Summary

Owns work items: readable `ISS-<n>` ids, GitHub-aligned fields, a block-tree body with Markdown projection, assignees, document links, strict seven-status transitions, trash and restore, and the `done` gate requiring a `deliverable` link or recorded no-deliverable reason. Every write runs in one transaction with audit and outbox rows.

## Configuration

None. `createIssue` takes a `requestId` and defaults to `backlog` (normal creates accept only initial `backlog` or `todo`; historical imports may seed terminal states); `updateIssue` / `setIssueStatus` take `baseRev`; `setIssueStatus` permits only `ISSUE_STATUS_TRANSITIONS`, treats same-status writes as no-ops, fills empty `startDate` on first `in_progress`, and lets terminal states reopen only to `backlog`; `updateIssueContent` takes `baseContentRev` and exactly one channel; `setAssignees` replaces the set; `linkDocument` / `unlinkDocument` take a role from the shared vocabulary.

## Model Experience

#### What the model sees

Titles, statuses, types, priorities, labels, assignees, and Markdown when a tool returns a work item. The tool contracts own what is exposed; the block tree stays behind the editor channel.

#### Token effect

None. The package carries no prompt text or tool definition.

#### KV Cache effect

None. It emits no request content and does not affect message ordering or cache markers.

## Known Limitations and Deferred Work

- The close gate accepts any single `deliverable` link; review rounds and multi-document acceptance criteria are not modelled. The domain enforces local transitions and the close gate only; DSH reviews, CI, and weighted approval stay external evidence.
- Imported historical GitHub issues may materialize a terminal state directly; ordinary creates accept only `backlog` or `todo`.
- Assignees are stored as member ids with no role distinction; "lead" versus "participant" belongs to the identity stage.
- Block-level operations (`applyBlockOps`, `splitBlock`, `mergeBlocks`) are not wired into the domain yet; the body is written through `updateIssueContent`.
- Cycle and module membership, saved views, and intake are out of this stage.
