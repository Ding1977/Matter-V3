# @matter/llm-agent-qoder

## Summary

Implements one Qoder subscription upstream for `@matter/llm-agent`: reads the local Qoder login state, signs gateway requests with the COSY headers, deduplicates the model catalog by upstream key, translates double-layer SSE into vendor-neutral deltas, and reads quota windows from the Qoder OpenAPI. It owns only Qoder wire facts; failure classification, retry, streaming assembly, and registration stay in `@matter/llm-agent`.

## Configuration

`createQoderUpstream({ region: "cn" | "global" })` defaults to the domestic site (`~/.qoder-cn`, `gateway.qoder.com.cn`). `configDir`, `baseUrl`, `openApiBaseUrl`, `fetch`, `now`, and `timeoutMs` are injectable for tests. Chat timing is separate: `timeouts: { connectTimeoutMs, streamIdleTimeoutMs }` bounds the wait for response headers (60 s default) and the longest gap between stream reads (300 s default), so a long answer that keeps producing is never cut short. `timeoutMs` (30 s default) bounds one-shot catalog, quota, and token-exchange requests. `QODER_ROUTE` is the matching `AgentRouteDescriptor` with provider id `qoder-agent`. Pass `pool` to inject a custom `AgentAccountPool`; the default is one account.

Credentials come from `~/.qoder*/.auth/user`; the file is AES-128-CBC encrypted with the first 16 characters of the sibling `machine_id` as both key and IV. When no CLI login exists, `QODERCN_PERSONAL_ACCESS_TOKEN`, `QODER_PERSONAL_ACCESS_TOKEN`, or `QODER_PAT` supplies a token: `pt-` is exchanged for a short-lived job token at `/api/v1/jobToken/exchange`, while `dt-` / `jt-` is used directly. Each call rereads the CLI file, so signing in again does not require a restart. The host must also register `AgentCatalogSource` with this route for the shared catalog and selector; `smoke:qoder` reads the upstream directly.

## Model Experience

#### What the model sees

The caller's system/developer text, user text, assistant text and tool calls, tool results, tool schemas, sampling fields, and the selected reasoning effort. Qoder-specific fields (`model_config`, `business`, and the thinking headers) are added on the outbound copy only.

#### Token effect

The adapter forwards Qoder's prompt/completion/cache counters as the disjoint DSH usage fields; it never estimates missing counts.

#### KV Cache effect

None. Qoder cache traffic is reported through `prompt_tokens_details.cached_tokens`; request ordering is unchanged.

## Known Limitations and Deferred Work

- Image parts are sent only for a model whose catalog entry carries `is_vl`; every other model keeps `["text"]`, so the engine projects images to placeholder text before they reach this package. File blocks always become placeholder text.
- The local machine must have a Qoder CLI login or a PAT in the environment; CI uses encrypted credential, PAT-exchange, and HTTP fixtures, not a live account.
- COSY signing with an exchanged PAT has an empty user id until a live account confirms the gateway accepts it; an `AUTH` failure here means the PAT path is not usable for direct inference.
- The system prompt is sent unchanged; Qoder's product-name fingerprint behavior and the D9 decision are not implemented here.
- Quota uses the Qoder OpenAPI Bearer endpoint, not the COSY gateway; accounts without that endpoint return an empty window list.
- Protocol constants (`cosy-version`, RSA key, custom alphabet) drift with the Qoder client and are verified only by fixture tests.
