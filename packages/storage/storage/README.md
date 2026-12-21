# @matter/storage

## Summary

Declares Matter's server-side storage contract: a synchronous, re-entrant transaction handle; repository ports for projects, issues, documents, labels/properties, identity and sessions, comments/watches/notifications, external links, infrastructure (id sequences, idempotency records, the audit stream, the transactional outbox, and full-text search), and Agent Channels (channels/participants/messages/handoffs/cursors/usage/approvals and webhook subscriptions, deliveries, alerts and dispatcher lease); online backup and integrity checks; and the stable failure codes callers route on. Business packages depend on this port only, so no domain code contains SQL.

## Configuration

None. This package exports types, `StorageError`, and the `assertSynchronous` guard that rejects a thenable transaction result; `@matter/storage-sqlite` owns the implementation.

## Model Experience

#### What the model sees

Nothing directly. Agent tools read and write work items and documents through their owning controllers, which use these ports; the tool contracts own what the model receives.

#### Token effect

None. The package carries no prompt text, schema, or tool definition.

#### KV Cache effect

None. It emits no request content and does not affect message order or cache markers.

## Known Limitations and Deferred Work

- Ports describe storage operations only; domain rules and authorization live in the owning domain packages.
- Backup writes one file at the caller's path; retention policy and scheduling belong to the host, not to this contract.
- Search covers titles and bodies only; reference edges are stored separately in `entity_edges`.
