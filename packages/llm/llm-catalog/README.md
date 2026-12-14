# @matter/llm-catalog

## Summary

The catalog control plane: registers `CatalogSource` plugins, merges their snapshots, diffs model state, keeps provider/model/overlay rows, and exposes provider cards, model rows, the selector projection, and the read-only directory the pi-ai adapter consumes. `MemoryCatalogStore` is the reference store; `JsonCatalogStore` persists the same rows to one atomic JSON snapshot. `AgentCatalogSource` observes registered agent routes through `ctx.llm` and labels them `registry`; it never registers an adapter or reads vendor credentials. The bus does not fetch upstream data itself and never owns request execution.

## Model Experience

#### What the model sees

Nothing directly. Provider and model descriptions in this catalog are used by settings and selectors; the adapter decides what enters a request.

#### Token effect

None by itself. A model row can carry context/output capacities and reference costs for consumers.

#### KV Cache effect

None. The catalog never touches request messages or cache markers.

`sync(provider, { minIntervalMs })` returns a `skipped` result without touching any source when the provider was observed inside the window; a failed last sync is never skipped. Manual sync omits the window.

## Known Limitations and Deferred Work

- `MemoryCatalogStore` is the reference; `JsonCatalogStore` rewrites the whole snapshot on each mutation, so it is durable but not a high-write store.
- `syncAll` covers managed providers only; pure catalog providers stay visible through `listCatalogProviders` without state rows.
- Gone confirmation uses two consecutive successful empty observations; a source failure suppresses gone transitions.
- The bus does not write provider profiles; serving projection is a separate consumer.
