# @matter/project

## Summary

Owns the project domain: readable `PRJ-<n>` ids from the sequence store, a key derived from the title and kept unique per workspace, lifecycle status (`planned` through `archived`) instead of deletion, revision-checked updates, and idempotent creation. Each write runs in one storage transaction that also appends the audit row, the outbox row, and the search entry, so a project never exists without its history.

## Configuration

None. Call `createProject` / `updateProject` / `archiveProject` / `getProject` / `listProjects` with a `MatterDb` and an `ActorContext`. `createProject` takes a `requestId` and returns `{ project, replayed }`; `updateProject` takes `baseRev` and fails with `storage/conflict` when the row moved on. Every function accepts an optional `now` clock.

## Model Experience

#### What the model sees

Project titles, keys, statuses, priorities, and lead ids when a tool returns them. The tool contracts own that projection.

#### Token effect

None. The package carries no prompt text or tool definition.

#### KV Cache effect

None. It emits no request content and does not affect message ordering or cache markers.

## Known Limitations and Deferred Work

- Archiving changes status only; there is no trash or purge flow for projects yet.
- Project membership and inheritance are left to the identity stage; `leadId` is stored but not enforced.
- Cycle and module grouping is not part of the project domain.
