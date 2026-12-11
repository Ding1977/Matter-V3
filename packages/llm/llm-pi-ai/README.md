# @dsh/llm-pi-ai

## Summary

Materializes one pi-ai route's models from the catalog directory and the provider profile's route intent. Profile entries carry credentials, endpoint, protocol, headers, and optional per-model corrections; they never copy context windows, costs, modalities, or compatibility facts. `createPiAiRouteAdapter` wraps the matching installed pi-ai provider, applies the materialized model list, and delegates `stream`; `loadPiAiExecutionModule` imports the installed `@earendil-works/pi-ai/providers/all`. Blocked models are skipped, hidden models stay dispatchable, and diagnostics name served ids that are missing from the catalog.

## Model Experience

#### What the model sees

Nothing from this package. The adapter's request conversion is outside it; this package only decides which model descriptors exist.

#### Token effect

None. Capacities are copied from catalog facts for downstream request sizing.

#### KV Cache effect

None. It never touches cache markers.

## Known Limitations and Deferred Work

- `createPiAiRouteAdapter` wraps the installed `@earendil-works/pi-ai@1.8.0` providers module; `loadPiAiExecutionModule()` loads it, and the real-module smoke test covers `deepseek`.
- OpenCode Go dispatch requires `options.sessionId` (sent as `x-opencode-session`); callers must pass it.
- Route-local `modelOverrides` win over catalog overrides; there is no merge provenance beyond `patchSources`.
- `subset` serving is an allowlist; subtractive `disabledModels` is not implemented.
