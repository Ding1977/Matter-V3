# @matter/client-data

## Summary

The Matter client's single data seam. Pages ask it for a resource and get a renderable state; it owns the RPC call, the query cache, invalidation, optimistic updates, and the resume cursor. It renders nothing and holds no domain rules.

## Use this package

The client plugin publishes one cache as the `matterData` service over the shell's Remote gateway; a page that receives it never reaches the transport itself.

```ts
import { apply, MATTER_DATA_SERVICE } from "@matter/client-data/client"

const cache = apply(ctx)
const state = await cache.read<IssueDto[]>("matterIssues/list", {})
```

A page reads through the seam and renders `QueryState`: `idle`, `loading`, `ready`, or `error`. It calls `depend` for each entity the read displays, so an event about that entity invalidates the read without the page subscribing to anything. Writes go through `write`, which invalidates the reads of the same namespace; `optimistic` returns a rollback the caller must run when the write fails.

## Understand the implementation

Three layers with one-way imports: `contract/` declares `MatterTransport`, `MatterClient`, `MatterEvent`, and the query state union; `domain/cache.ts` holds the pure cache and takes a transport; `apply/` mounts the selected generated Remote contributions and forwards cache calls to the installed `matterIssues`, `matterProjects` and `matterDocuments` namespaces.

The cache keys a read by method plus a sorted, JSON-serialized parameter string, so two call sites with equal parameters share one entry. Concurrent non-refresh reads of one key merge into a single in-flight call. A refresh or a write invalidation supersedes an older in-flight read, so a late response cannot overwrite the fresh value. A failed call settles as `error` and never as an empty result. Invalidation is per key, not per table: events address one entity, and unknown event types are ignored so a newer Host cannot blank an older client.

## Model Experience

#### What the model sees

Nothing. This package is browser-side data plumbing.

#### Token effect

None.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

- The event feed is not connected: `dispatch` accepts events, but nothing subscribes to the Host stream yet, so invalidation is driven by writes only.
- No persistence: a reload starts with an empty cache and `cursor()` returns `0`.
- Optimistic patches only apply to a key that already holds a settled value; a patch against `idle` is a no-op rather than a queued mutation.
- Retry and backoff are not implemented; a failed read stays failed until a caller asks for a refresh.
- The generated-method adapter forwards at most one named argument positionally; all current Matter methods take zero or one argument. A future multi-argument contract needs an explicit call mapping.
