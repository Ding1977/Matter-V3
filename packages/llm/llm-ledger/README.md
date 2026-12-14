# @matter/llm-ledger

## Summary

Hourly usage ledger with immutable cost, daily rollup, garbage collection, balances, plans, audits, and dashboard aggregates. A usage row is keyed by provider, model, hour, pricing reference, and unit; the same hour can hold separate peak and off-peak rows. Daily rollups keep provider/model/unit/pricing dimensions, so overview, series, heatmap, and per-provider cards still read historical usage after `gc` removes the hourly rows. `journalUsage` deduplicates by `(sessionId, seq)`, and `gc` only removes hourly rows whose day was already rolled up. `JsonLedgerRepository` persists the same state to one atomic snapshot.

## Model Experience

#### What the model sees

Nothing. The ledger is a host-side accounting read model.

#### Token effect

None. It records token counts supplied by the meter.

#### KV Cache effect

None. It only aggregates cache-read and cache-write counters.

## Known Limitations and Deferred Work

- `JsonLedgerRepository` rewrites the whole snapshot on each mutation; it is durable but not a high-write store. A SQLite implementation must preserve the same keys, accumulation, and transaction semantics.
- Mixed currencies are reported, not converted; conversion happens before the row is written.
- `dashboard` generates a 364-day heatmap on each call; a large history may need a cached rollup.
- Plans and audits are stored but not surfaced by this package.
- Older snapshots without dimensional `dailyRows` keep their global `daily` points, but cannot answer provider/model history after their hourly rows are collected.
