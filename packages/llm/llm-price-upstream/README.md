# @matter/llm-price-upstream

## Summary

Upstream price adapters for DeepSeek, OpenCode, CommandCode, Z.ai, and MiniMax. Each adapter fetches one provider endpoint and parses token rates, peak/off-peak windows, or plan records into versioned `PriceBook` and `PlanRecord` values. DeepSeek carries the off-peak window; the subscription providers return plans; Z.ai and MiniMax can return both. Fetch and parse failures are structured, not thrown.

## Model Experience

#### What the model sees

Nothing. Prices and plans are host-side accounting facts.

#### Token effect

None. The adapters never build requests.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

- Default endpoints are placeholders; provider pages and payloads can change and are configured at assembly.
- Command Code's public pricing page is not a working v1 endpoint; `commandcodePricingAdapter` remains available for a deployment-provided URL but is not part of `firstVersionPriceAdapters()`.
- Promotion lists are not imported from upstream in v1; only base rates, windows, and plans.
- Adapters parse one documented payload shape; unknown shapes fail as structured errors.
- No credentials are handled here; endpoints are assumed to be public price pages.
