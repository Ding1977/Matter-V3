# @matter/issue

## Summary

Owns the work-item domain: readable `ISS-<n>` ids, the fields the GitHub mirror needs (type, priority, `kind` and `area` labels, milestone, dates), a block-tree body with a Markdown projection, any number of assignees, document links with a role, trash and restore, and the close gate that refuses `done` until a `deliverable` link or a recorded no-deliverable reason exists. Every write runs in one transaction that also appends the audit row and the outbox row.

## Configuration

None. `createIssue` takes a `requestId` and writes fields plus body in one call; `updateIssue` / `setIssueStatus` take `baseRev`; `updateIssueContent` takes `baseContentRev` and exactly one channel; `setAssignees` replaces the set; `linkDocument` / `unlinkDocument` take a role from the shared vocabulary.

## Model Experience

#### What the model sees

Titles, statuses, types, priorities, labels, assignees, and Markdown when a tool returns a work item. The tool contracts own what is exposed; the block tree stays behind the editor channel.

#### Token effect

None. The package carries no prompt text or tool definition.

#### KV Cache effect

None. It emits no request content and does not affect message ordering or cache markers.

## Known Limitations and Deferred Work

- The close gate accepts any single `deliverable` link; review rounds and multi-document acceptance criteria are not modelled.
- Assignees are stored as member ids with no role distinction; "lead" versus "participant" belongs to the identity stage.
- Block-level operations (`applyBlockOps`, `splitBlock`, `mergeBlocks`) are not wired into the domain yet; the body is written through `updateIssueContent`.
- Cycle and module membership, saved views, and intake are out of this stage.
