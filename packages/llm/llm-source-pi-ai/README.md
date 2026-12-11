# @dsh/llm-source-pi-ai

## Summary

Turns the installed `@earendil-works/pi-ai/providers/all` catalog into a zero-network `CatalogSource`. `readerFromPiAiModule` adapts the real module's `builtinProviders`, `getBuiltinModels`, and `getBuiltinModelDataGeneratedAt`; `createPiAiSource` indexes built-in providers once, normalizes chat models (id, name, endpoint, capacities, modalities, reasoning levels, USD reference cost), and computes a content version from the catalog generation timestamp and model fact hashes. It never calls the network.

## Model Experience

#### What the model sees

Nothing. The source only describes models for the catalog and settings surfaces.

#### Token effect

None. Capacities and costs are copied into catalog facts for consumers.

#### KV Cache effect

None. The source never builds request messages.

## Known Limitations and Deferred Work

- Only chat models are normalized; image and classifier catalogs stay outside this source.
- Tool-call and freeform capabilities are left undefined because the pi-ai chat catalog does not expose them in this reader.
- The reader is injected; wiring to the real package is a thin adapter at the assembly layer.
- Provider facts reflect the installed package generation, not live provider probes.
