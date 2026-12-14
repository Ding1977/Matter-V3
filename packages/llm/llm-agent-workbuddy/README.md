# @matter/llm-agent-workbuddy

## Summary

Implements WorkBuddy as a `@matter/llm-agent` upstream: resolves the engine credential, reads the App's local model catalog, translates DSH messages into the OpenAI-compatible wire shape, parses SSE, and maps WorkBuddy's in-band channel errors. This is best-effort: the upstream actively changes its channel checks.

## Configuration

`createWorkBuddyUpstream({ apiKey, cacheDir })` defaults the key to `CODEBUDDY_API_KEY` / `WORKBUDDY_API_KEY` and the cache to `~/.workbuddy/cache`. Chat timing is separate: `timeouts: { connectTimeoutMs, streamIdleTimeoutMs }` bounds the wait for response headers (60 s default) and the longest gap between stream reads (300 s default), so a long answer that keeps producing is never cut short. `timeoutMs` (30 s default) bounds one-shot catalog requests. `WORKBUDDY_ROUTE` is the matching `AgentRouteDescriptor` with provider id `workbuddy-agent`. Pass `pool` to inject a custom `AgentAccountPool`; the default is one account.

`rewriteProductName` is on by default. It rewrites only the outbound system/developer copy (`DeepSeek Harness` → `DSH`, `workspace root` → `working directory`); the session log and every other provider stay unchanged. Set `rewriteProductName: false` only if the upstream stops rejecting the DSH product name.

## Model Experience

#### What the model sees

The caller's system/developer text, user text, assistant text and tool calls, tool results, tool schemas, sampling fields, and the selected reasoning level. Compatibility rewrites apply only to the outbound instruction copy.

#### Token effect

The adapter forwards the upstream prompt/completion/cache counters as disjoint DSH usage fields; it never estimates missing counts.

#### KV Cache effect

None. Cache traffic is reported through the upstream usage frame.

## Known Limitations and Deferred Work

- The upstream rejects the DSH product name with `11128` when the full DSH system prompt is present; the scoped instruction rewrite is the compatibility boundary.
- The catalog is read from the App cache, not the `/v3/config` endpoint; a cache format change makes the route unregistered.
- Image parts are sent only for the models in `WORKBUDDY_VISION_MEASURED`. The catalog marks nearly every entry `supportsImages`, but at least one of those models rejects images on the wire, so the catalog alone cannot decide. File blocks always become placeholder text.
- Tool results and tool descriptions are not rewritten by `rewriteProductName`.
