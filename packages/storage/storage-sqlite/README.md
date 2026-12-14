# @matter/storage-sqlite

## Summary

Implements Matter's storage ports over Node's built-in `node:sqlite`: it claims or verifies the database file through `PRAGMA application_id`, applies versioned migrations kept in `matter_meta`, runs top-level transactions as `BEGIN IMMEDIATE` with nested calls as savepoints, provides the id-sequence, idempotency, audit, outbox, and full-text repositories, and writes consistent copies through `VACUUM INTO`. This is the only workspace package that contains SQL.

## Configuration

`openMatterDb({ file, workspaceId, now, busyTimeoutMs, backupDir })` owns the connection. `now` drives idempotency expiry and backup timestamps; `backupDir` overrides where the pre-migration safety copy lands. The handle exposes `transaction`, `read`, `backup`, `integrity`, `onCommitted`, and `close`.

## Model Experience

#### What the model sees

Nothing directly. The outbox and audit rows this provider writes are consumed by Matter's own timeline and sync layers; the model sees work items and documents only through their controllers.

#### Token effect

None. No prompt text, schema, or tool definition originates here.

#### KV Cache effect

None. The provider never touches request content, message order, or cache markers.

## Known Limitations and Deferred Work

- `node:sqlite` is experimental in Node 24 and prints an `ExperimentalWarning` on first use.
- Driver failures keep their `node:sqlite` identity; only contract violations become `StorageError`, so domain packages translate constraint and lock errors themselves.
- One connection serves all readers and writers; multi-process deployment needs a separate shared-writer design.
- Search indexes titles and bodies only and requires at least three characters for the trigram path; one- and two-character queries scan with `LIKE`.
- `entity_edges` and the reference graph arrive with `@matter/blocks`, and the issue, project, and document repositories arrive in P3.3.
