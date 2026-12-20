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

A page reads through the seam and renders `QueryState`: `idle`, `loading`, `ready`, or `error`. It calls `depend` for each entity the read displays, so an event about that entity invalidates the read without the page subscribing to anything. Writes go through `write`, which invalidates the reads of the written namespace and the reference reads derived from work-item or document writes; `optimistic` returns a rollback the caller must run when the write fails.

## Understand the implementation

Three layers with one-way imports: `contract/` declares `MatterTransport`, `MatterClient`, `MatterEvent`, and the query state union; `domain/cache.ts` holds the pure cache and takes a transport; `apply/` supplies that transport from `ctx.remote`, preferring a legacy string-dispatch `call` and otherwise invoking the mounted namespace object (`gateway.<namespace>` or `ctx.get("remote.<namespace>")`) and unwrapping the generated `{ ok, value, error }` envelope.

The cache keys a read by method plus a sorted, JSON-serialized parameter string, so two call sites with equal parameters share one entry. Concurrent reads of one key merge into a single in-flight call. A failed call settles as `error` and never as an empty result. Invalidation is per key, not per table: `dispatch` matches entity keys and `kind:*` dependencies, honors batched `ids`, and ignores unknown event types so a newer Host cannot blank an older client. `dispatchReset` invalidates every read and resets the cursor; an invalidation drops an in-flight result from settling the cache.

## Model Experience

#### What the model sees

Nothing. This package is browser-side data plumbing.

#### Token effect

None.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

- The `@matter/client-data/client` plugin itself does not subscribe to the Host stream; `@matter/ui-matter`'s remote source connects `matterEvents/follow` into the cache it reads through. A standalone `matterData` consumer without that feed still gets write invalidation only.
- No persistence: a reload starts with an empty cache and `cursor()` returns `0`.
- Optimistic patches only apply to a key that already holds a settled value; a patch against `idle` is a no-op rather than a queued mutation.
- Retry and backoff are not implemented; a failed read stays failed until a caller asks for a refresh.
