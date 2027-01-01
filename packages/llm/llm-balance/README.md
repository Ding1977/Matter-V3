# @matter/llm-balance

## Summary

Balance adapters for DeepSeek, OpenCode, CommandCode, Z.ai, MiniMax, OpenRouter, Vercel AI Gateway, and AMR, plus a two-tier refresh plan. Each adapter owns one provider's endpoint, credential reference, header shape, payload parser, and billing mode (`plan` or `payg`); failures are graded as `auth`, `quota`, `upstream-changed`, or `network`, and one failing provider never blocks the rest. Percentage windows normalize to `quotaTotal=100` and a clamped `quotaUsed`; `fetchBalance` retries network errors and HTTP 5xx up to three attempts, while the caller keeps the last good rows and marks them stale.

An adapter may declare one follow-up read whose payload refines its parsed windows and can attach `plan` facts (name, amount, interval, status, subscribedAt, renewsAt); a failed follow-up keeps the parsed windows. A multistep adapter can declare `read` and grade failures with `BalanceReadError`; AMR reads the account host (workspaces → preflight → summary) with `AMR_CONTROL_KEY`, and Vercel reads credits plus Token Pass windows.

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
