# @matter/llm-catalog-kit

## Summary

Pure contracts and helpers for DSH's model catalog: normalized model/provider shapes, the `CatalogSource` seam, storage-key normalization, vendor-prefix display names, stable fact hashes, and shared event names. It has no plugin entry, storage, or runtime state; every consumer imports these types instead of restating them.

## Model Experience

#### What the model sees

Nothing. This package is a library used by host plugins; it does not add prompt text, tools, or model-visible output.

#### Token effect

None by itself. Consumers decide whether a catalog change affects a request.

#### KV Cache effect

None. The package never touches request messages or cache markers.

## Known Limitations and Deferred Work

- Source-specific normalization (pi-ai, registry, live, manual) lives in the source packages.
- `factsHashOf` covers model facts only; provider facts and source versions are hashed by the bus.
- Key normalization is path-safe but not a security boundary; callers still validate provider ids at configuration time.
