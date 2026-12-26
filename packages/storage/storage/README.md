# @matter/storage

## Summary

Declares Matter's server-side storage contract: a synchronous, re-entrant transaction handle; the repository ports P3.1 owns (id sequences, idempotency records, the audit stream, the transactional outbox, and full-text search); online backup and integrity checks; and the stable failure codes callers route on. Business packages depend on this port only, so no domain code contains SQL.

## Configuration

None. `apply`-style wiring arrives with the Cordis plugin in P3.3; this package exports types, `StorageError`, and the `assertSynchronous` guard that rejects a thenable transaction result.

## Model Experience

#### What the model sees

Nothing directly. Agent tools read and write work items and documents through their owning controllers, which use these ports; the tool contracts own what the model receives.

#### Token effect

None. The package carries no prompt text, schema, or tool definition.

#### KV Cache effect

None. It emits no request content and does not affect message order or cache markers.

## Known Limitations and Deferred Work

- Only the infrastructure repositories are declared here; issue, project, and document repositories are added by their owning domain packages in P3.3.
- Backup writes one file at the caller's path; retention policy and scheduling belong to the host, not to this contract.
- Search covers titles and bodies only; reference edges from block trees arrive with `@matter/blocks`.
