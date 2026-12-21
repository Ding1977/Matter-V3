# @matter/storage-sqlite

## Summary

Implements Matter's storage ports over Node's built-in `node:sqlite`: it claims or verifies the database file through `PRAGMA application_id`, applies versioned migrations kept in `matter_meta` through `MATTER_SCHEMA_VERSION` (26), runs top-level transactions as `BEGIN IMMEDIATE` with nested calls as savepoints, provides the infrastructure, project/issue/document/label, identity, interaction and Agent Channel repositories (channels/participants/messages/handoffs/cursors/usage/approvals and webhook subscriptions, deliveries, alerts, dispatcher lease), and writes consistent copies through `VACUUM INTO`. This is the only workspace package that contains SQL.

## Configuration

`openMatterDb({ file, workspaceId, now, busyTimeoutMs, backupDir })` owns the connection. `now` drives idempotency expiry and backup timestamps; `backupDir` overrides where the pre-migration safety copy lands. The handle exposes `transaction`, `read`, `backup`, `integrity`, `onCommitted`, and `close`. After ordered migrations, including on a database already stamped at version 26, it reconciles `agent_channel.paused_at` and adds the column idempotently when missing without changing `matter_meta.version`; a mainline v14 database that advanced through v15–v26 without the branch's v14 `ALTER` receives the column here.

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
