# @matter/llm-balance

## Summary

Balance adapters for DeepSeek, OpenCode, CommandCode, Z.ai, MiniMax, OpenRouter, Vercel AI Gateway, and AMR. Each adapter owns one provider's endpoint, credential, headers, parser, and billing mode (`plan` or `payg`); failures grade `auth`, `quota`, `upstream-changed`, or `network`, and one failing provider never blocks the rest. Percentage windows normalize to `quotaTotal=100` and clamped `quotaUsed`; `fetchBalance` retries network errors and HTTP 5xx three times, keeping stale last-good rows.

One optional follow-up read refines windows and attaches `plan` facts; failures keep parsed windows. AMR reads the account host with `AMR_CONTROL_KEY`; Vercel reads credits plus Token Pass windows.

## Model Experience

#### What the model sees

Nothing. Balances are host-side accounting facts.

#### Token effect

None. The adapters only read quota and money windows.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

- Default endpoints are placeholders configurable at assembly; provider pages and payloads can change.
- Adapters normalize only the fields they can name; unknown payload shapes fail as `upstream-changed`.
- CommandCode's monthly total comes from a plan catalog copied from the official CLI; an unknown plan id, or a remainder above the catalog total, leaves the month window without a total. Its monthly reset comes from the subscription's `currentPeriodEnd`, its plan facts come from the subscription (verified plan fees only), and the 5h/week `resetAt` is omitted when upstream returns 0 for an unused window.
- The package does not persist rows; the ledger owns storage and stale marking.
- Credentials come from the injected resolver; no OAuth flow is implemented.
