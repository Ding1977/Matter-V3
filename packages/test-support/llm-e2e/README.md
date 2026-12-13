# @matter/llm-e2e

## Summary

End-to-end tests for the LLM domain. They wire the real `@earendil-works/pi-ai/providers/all`, upstream price source, catalog bus, accounting store, ledger, read/write facades, and pure views into one flow, and publish every service on a real Cordis `Context`.

## Model Experience

#### What the model sees

Nothing. This package only contains tests.

#### Token effect

None.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

- Tests use injected fetchers for price/balance payloads; the pi-ai module and Cordis context are real.
- The suite covers one provider path; broader provider matrices belong in follow-up fixtures.
- No browser automation is included; the web demo is built separately.
