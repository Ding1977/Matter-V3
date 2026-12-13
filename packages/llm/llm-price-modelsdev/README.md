# @matter/llm-price-modelsdev

## Summary

Fallback price source over `https://models.dev/api.json`. It supplies USD reference rates for providers without a dedicated upstream adapter and returns no peak/off-peak windows or plans. The source applies to every provider; a provider absent from the payload is reported as not applicable rather than as a failure.

## Model Experience

#### What the model sees

Nothing. These rates only feed accounting and settings.

#### Token effect

None.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

- models.dev carries a single reference rate per model; it cannot express peak/off-peak or promotions.
- The full payload is large; the assembly should cache it and refresh on a slow tier.
- Rates are USD per million tokens and are converted by the quote resolver.
- Provider/model naming mismatches are not aliased yet.
