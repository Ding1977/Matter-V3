# @matter/llm-agent-host

## Summary

Composes the Qoder, Trae, and WorkBuddy upstreams into one `ctx.llmAgent` service. Each vendor plugin owns one route and one service; mounting all three separately would provide the same service key three times, so the host mounts this package instead.

## Configuration

`apply(ctx, { qoder, trae, workbuddy, mode })` enables every vendor by default. Pass `false` to skip one, or a vendor-specific options object to set credentials, catalog paths, or compatibility switches. `mode: "shadow"` observes without registering adapters.

Without an explicit WorkBuddy credential option, the host resolves `CODEBUDDY_API_KEY` or `WORKBUDDY_API_KEY` from the optional Host `credentials` service before the adapter's environment fallback.

Each vendor accepts `timeouts: { connectTimeoutMs, streamIdleTimeoutMs }` for its chat route. The connect deadline covers the wait for response headers; the idle bound covers the longest gap between stream reads, so a long answer that keeps producing is never cut short. Defaults are 60 s and 300 s. The separate `timeoutMs` option bounds one-shot catalog, quota, and token-exchange requests.

## Model Experience

#### What the model sees

Nothing directly. The composed upstreams keep their own message and tool translation; this package only selects which routes participate.

#### Token effect

None. Each vendor adapter reports its own usage.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

- The host imports all three vendor packages, so it is a deployment composition package rather than a generic extension point.
- Vendor preflight is still per route; a missing credential leaves that vendor unregistered and the others unaffected.
