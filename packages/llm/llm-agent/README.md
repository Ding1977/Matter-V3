# @matter/llm-agent

## Summary

Owns the vendor-neutral contract for subscription agent upstreams: one `AgentUpstream` interface, one `AgentAdapter` base class over `LlmAdapter`, and the shared skeleton for failure classification, retry policy, stream assembly, reasoning-effort mapping, catalog caching, quota windows, and account pools. Vendor packages translate only their private wire protocol; they do not reimplement DSH streaming, failure, or registration semantics.

## Configuration

`apply(ctx, options)` publishes `ctx.llmAgent` and registers each ready route with `ctx.llm.registerAdapter`. The host passes `mode: "shadow" | "live"`, `routes`, and `upstreams`; `shadow` observes credentials, catalogs, and quota but registers no adapter, while `live` preflights every route before registering it. A route failing credential or catalog preflight is reported through `ctx.llmAgent.diagnostics()` and left unregistered. `provider` is the stable route id, `upstream.id` names the vendor protocol, and `defaultModel` selects the catalog entry used when a caller omits one.

## Model Experience

#### What the model sees

Nothing from this package. It forwards the caller's `GenerateOptions` messages and tools through the vendor upstream; the vendor package owns the wire projection.

#### Token effect

None. It forwards the vendor-reported `TokenUsage` unchanged and never estimates or rewrites token counts.

#### KV Cache effect

None. It preserves message order and cache fields; the vendor package decides whether the wire protocol has a cache marker.

## Known Limitations and Deferred Work

- M0 provides no vendor protocol, no remote settings surface, and no multi-account pool beyond a single-account implementation.
- `AgentUpstream` carries quota windows as a side channel; it does not persist them or convert credits into token prices.
- The conformance helpers cover adapter-level stream, failure, effort, and catalog behavior; vendor wire fixtures remain the vendor package's responsibility.
