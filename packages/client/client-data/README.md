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

A page reads through the seam and renders `QueryState`: `idle`, `loading`, `ready`, or `error`. It calls `depend` for each entity the read displays (or `issue:*` for a list), so an event about that entity invalidates only dependent reads. `dispatch` applies one event, `dispatchReset` invalidates every read and resets the cursor, and writes go through `write`, which invalidates the reads of the same namespace; `optimistic` returns a rollback the caller must run when the write fails.

## Understand the implementation

Three layers with one-way imports: `contract/` declares `MatterTransport`, `MatterClient`, `MatterEvent`, and the query state union; `domain/cache.ts` holds the pure cache and takes a transport; `apply/` supplies that transport from `ctx.remote`.

The cache keys a read by method plus a sorted, JSON-serialized parameter string, so two call sites with equal parameters share one entry. Concurrent reads of one key merge into a single in-flight call. A failed call settles as `error` and never as an empty result. Invalidation is per key, not per table: events address one entity, and unknown event types are ignored so a newer Host cannot blank an older client.

## Model Experience

#### What the model sees

Nothing. This package is browser-side data plumbing.

#### Token effect

None.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

- `apply` still assumes `ctx.remote.call` and does not attach the event feed; the supported fixture is `@matter/ui-matter` remote source, which mounts `matterEvents/follow`, calls `dispatch` / `dispatchReset`, reconnects from the cache cursor, disposes with the plugin, and notifies page subscribers.
- No persistence: a reload starts with an empty cache and `cursor()` returns `0`.
- Optimistic patches only apply to a key that already holds a settled value; a patch against `idle` is a no-op rather than a queued mutation.
- Retry and backoff are not implemented; a failed read stays failed until a caller asks for a refresh.
