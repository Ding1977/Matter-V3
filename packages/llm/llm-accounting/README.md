# @matter/llm-accounting

## Summary

Accounting facade over the price book, manual FX, usage ledger, and balance ledger. It stores one account per provider, one current price book per provider/model, plans, FX rates, and source cursors; `MemoryAccountingStore` is the reference and `JsonAccountingStore` persists the same rows to one atomic snapshot; `refreshPrices` fetches applicable `PriceSource`s in caller order and keeps the first book per model; `recordUsage` resolves the effective quote, freezes the cost on the hourly row, and emits the shared usage event; `refreshBalances` writes balance windows and keeps the last good values on failure. It never computes cost in a consumer.

## Model Experience

#### What the model sees

Nothing. Accounting is host-side.

#### Token effect

None. The meter supplies token counts.

#### KV Cache effect

None. Cache counters are only aggregated.

## Known Limitations and Deferred Work

- `JsonAccountingStore` rewrites the whole snapshot on each mutation; it is durable but not a high-write store.
- Only `per_million_tokens` usage is priced automatically; credit and percent rows need an explicit amount.
- Balance adapters are injected; this package does not pick endpoints. `resolveOpenCodeKey` and `resolveCommandCodeKey` resolve local provider credentials for the host assembly.
- Promotion and FX editing surfaces are outside this package.
