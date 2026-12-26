# @matter/llm-balance

## Summary

Balance adapters for DeepSeek, OpenCode/OpenCode Go, CommandCode, Z.ai, MiniMax, and OpenRouter (reads `/api/v1/credits`), plus a two-tier refresh plan. Each adapter owns one provider's endpoint, credential reference, header shape, and payload parser; failures are graded as `auth`, `quota`, `upstream-changed`, or `network`, and one failing provider never blocks the rest. OpenCode and MiniMax percentage windows set `quotaTotal` to 100 and a clamped `quotaUsed` (OpenCode reports the used percentage; MiniMax reports the remaining percentage, so used is 100 minus remaining) for progress-bar display. `fetchBalance` retries thrown network errors and HTTP 5xx up to three attempts with 250 ms and 600 ms backoff; 4xx responses and aborted calls are not retried. The caller keeps the last good rows and marks them stale. `pnpm run smoke:live-opencode` exercises the OpenCode Go balance and a real DeepSeek stream through pi-ai.

An adapter may declare one follow-up read whose payload refines its parsed windows; a failed follow-up keeps the parsed windows.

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
- CommandCode's monthly total comes from a plan catalog copied from the official CLI; an unknown plan id, or a remainder above the catalog total, leaves the month window without a total.
- The package does not persist rows; the ledger owns storage and stale marking.
- Credentials come from the injected resolver; no OAuth flow is implemented.
