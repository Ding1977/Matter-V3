# @matter/llm-pricing

## Summary

Pure price-book contracts and one deterministic quote resolver for DSH's LLM accounting. A book holds reference rates, peak/off-peak windows, and time-bounded promotions; `quotePrice` applies at most one window and one promotion, converts upstream currency to CNY through a manual FX rate (a `per_credit` book prices plan credits, so it never converts), and reports the next change. It has no storage, network, or plugin entry.

## Model Experience

#### What the model sees

Nothing. This package only resolves prices for host-side accounting and settings surfaces.

#### Token effect

None. It never builds or trims request tokens.

#### KV Cache effect

None. It never touches prompt caching or request messages.

## Known Limitations and Deferred Work

- Only `stackPolicy: "exclusive"` is implemented; `"stack"` is refused with `STACK_POLICY_NOT_IMPLEMENTED`.
- FX rates are manual; there is no ECB or provider-billing integration.
- `nextChangeAt` is computed by scanning up to eight local days; it is a UI hint, not a scheduler.
- Plan/credit providers may return plans without token rates; this package only quotes token rates.
- Overlapping windows are a configuration error, not a precedence rule.
