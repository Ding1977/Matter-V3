# @matter/llm-serving

## Summary

Pure serving projection for one provider: computes catalog, served, blocked, hidden, and selectable id sets from model flags and provider intent. `served` controls what the adapter may execute; `hidden` only removes a model from the picker; provider soft-disable empties the picker but does not invent a second catalog.

## Model Experience

#### What the model sees

Nothing. The package only computes id sets for host-side serving and selection.

#### Token effect

None. It never changes request content.

#### KV Cache effect

None. It never touches cache markers.

## Known Limitations and Deferred Work

- The plan is pure; persisting `served` and `appliedVersion` belongs to the catalog bus.
- `subset` mode uses an allowlist; there is no subtractive `disabledModels` mode yet.
- Provider-level configuration (credentials, endpoint) is outside this package.
