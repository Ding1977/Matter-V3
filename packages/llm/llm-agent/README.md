# @matter/llm-agent

## Summary

Owns the vendor-neutral contract for subscription agent upstreams: one `AgentUpstream` interface, one `AgentAdapter` base class over `LlmAdapter`, and the shared skeleton for failure classification, retry policy, stream assembly, reasoning-effort mapping, catalog caching, quota windows, and account pools. Vendor packages translate only their private wire protocol; they do not reimplement DSH streaming, failure, or registration semantics.

## Configuration

`apply(ctx, options)` publishes `ctx.llmAgent` and registers each ready route with `ctx.llm.registerAdapter`. The host passes `mode: "shadow" | "live"`, `routes`, and `upstreams`; `shadow` observes credentials, catalogs, and quota but registers no adapter, while `live` preflights every route before registering it. A route failing credential or catalog preflight is reported through `ctx.llmAgent.diagnostics()` and left unregistered. `provider` is the stable route id, `upstream.id` names the vendor protocol, and `defaultModel` selects the catalog entry used when a caller omits one.

`SingleAccountPool` is the default. `RotatingAccountPool` adds round-robin selection, quota-first ordering, cooldown after rate-limit/auth/quota failures, and session stickiness keyed by `request.sessionId`. `AgentAdapter` fails over to the next account only before the first emitted chunk; after partial output it returns the failure instead of duplicating content. Vendor constructors accept a `pool` option, but their credential stores still resolve one credential until per-account credentials land.

`ctx.llmAgent.setServedModels(provider, ids)` restricts one registered adapter to the model-settings allowlist: disabled ids disappear from `listModels` and fail resolution with `UNKNOWN_MODEL`; `undefined` clears the restriction. `ctx.llmAgent.catalogModels` and `resolveCatalogModel` read the registered adapter's upstream catalog independent of that allowlist so `AgentCatalogSource` keeps full membership when settings hide or block a model; `AgentAdapter` exposes the same pair as `catalogModels` and `resolveCatalogModel`.

`AgentChatCall` carries the request plus the image bytes the adapter read for that attempt. `readRequestImages` turns durable `ImageBlock` references into data URLs through the attachment service, `imageTargetFor` applies the route's pixel and byte budget, and `contentParts` projects blocks into multimodal parts with a visible placeholder for an image that could not be read. `advertisedModalities` is the rule that keeps a vendor honest: a route declares `["text", "image"]` only when the catalog says the model sees images *and* the channel actually builds image parts.

`resolveAgentTimeouts` splits request timing into a connect deadline and a stream idle bound. `connectGuard` arms the deadline and is released once response headers arrive, because a fetch signal covers the whole exchange; `idleGuardedBody` wraps the response body and aborts only when no chunk arrives within the idle bound, so a long answer that keeps producing is never cut short. A tripped bound surfaces as a `DOMException` named `TimeoutError`, which `normalizeAgentFailure` maps to `TIMEOUT` rather than the non-retryable `UNKNOWN` fallback.

## Model Experience

#### What the model sees

Nothing from this package. It forwards the caller's `GenerateOptions` messages and tools through the vendor upstream; the vendor package owns the wire projection.

#### Token effect

None. It forwards the vendor-reported `TokenUsage` unchanged and never estimates or rewrites token counts.

#### KV Cache effect

None. It preserves message order and cache fields; the vendor package decides whether the wire protocol has a cache marker.

## Known Limitations and Deferred Work

- M0 provides no vendor protocol and no remote settings surface. The rotating pool is available, but vendor credential stores still resolve one credential; per-account credentials are deferred.
- `AgentUpstream` carries quota windows as a side channel; it does not persist them or convert credits into token prices.
- A vendor that publishes a per-model credit multiplier reports it as `AgentModel.creditMultiplier`; a vendor that lists token prices reports `AgentModel.cost` (`AgentTokenCost`: per-million input/output/cache-read rates plus their currency). `billingFacts()` reads one catalog and returns both maps, dropping unusable numbers. A vendor that publishes neither stays unpriced.
- The conformance helpers cover adapter-level stream, failure, effort, catalog, and pool behavior; vendor wire fixtures remain the vendor package's responsibility.
