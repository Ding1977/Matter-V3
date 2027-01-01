# @matter/llm-gateway

## Summary

Standalone loopback model gateway: aggregates standard and private agent catalogs, serves `/v1/models` and OpenAI-compatible chat completions (standard byte passthrough, MiniMax Anthropic conversion, private agent adapters), enforces virtual keys with model allowlists, exposes admin endpoints, and appends per-day usage JSONL. It runs in its own Node process with a private data directory and never writes DSH state.

## Running

`node packages/llm/llm-gateway/src/cli.ts [--port 4320] [--host 127.0.0.1] [--config <gateway.json>] [--data-dir <dir>]` starts the gateway; `--help` and `--version` are also supported. Library callers use `createGateway(options)` and receive `listen()`, `close()`, `address()`, `refreshCatalog()`, `preflight()`, `catalog`, `keys`, and `credentials`. The bind host is restricted to `127.0.0.1`, `::1`, or `localhost`; wildcard and non-loopback hosts fail validation. A missing default config is created at 0600; an explicit missing or invalid config fails fast.

## Data directory and configuration

`gateway.json` (`version: 1`) accepts `host`, `port`, `auth` (`required` only), `adminKeyEnv` (default `MATTER_GATEWAY_ADMIN_KEY`), optional `adminKey`, `catalogRefreshIntervalMs` (default 900000; `0` disables the timer), `upstreamTimeoutMs`, optional `pricing: { version: 1, fx?, books }`, and `providers.<id>` with `enabled`, `baseURL`, `apiKeyEnv` (string or array), optional `keychain: {service?, account?}`, `headers`, manual `models`, `authFile`, `configDir`, `home`, `stateDbPath`, `cacheDir`, `region`, `rewriteProductName`, and `timeoutMs`. Unknown fields, unknown providers, and a plaintext `apiKey` field are rejected. `gateway.json.example` contains the default configuration with references only.

Each `pricing.books` entry is a `@matter/llm-pricing` `PriceBook` (exact `provider`/`model`, `currency`, `unit`, `base: TokenRates` per million tokens, optional `PriceWindow` peak/off-peak windows, `Promotion` entries, `verifiedAt`, `version`); optional `pricing.fx` is a manual `FxRate` (`from`, `to: "CNY"`, `rate`, `asOf`, `source: "manual"`). Quotes, peak/off-peak windows, promotions, and FX stale/missing rules come from `@matter/llm-pricing` `quotePrice`; the gateway only multiplies the resolved rates by reported tokens. Only `unit: "per_million_tokens"` books that quote in CNY or USD (directly or via FX) produce a cost; a missing book, missing tokens, another unit/currency, or an invalid book leaves the cost absent and never guesses a price.

Data lives in `$MATTER_GATEWAY_HOME` or `~/.matter-llm-gateway/` (directory 0700): `gateway.json`, `gateway-keys.json`, `gateway-catalog.json` (written atomically, mode 0600), and `gateway-usage-YYYY-MM-DD.jsonl` (30-day retention). Provider enabled gates and model overlays persist in `gateway-catalog.json`; `gateway.json`'s `enabled` is the first-start default.

## Catalog

Nine providers are known: `opencode-go`, `commandcode`, `zai`, `minimax`, `deepseek`, and `openrouter` read live `/models` listings (`zai` and `deepseek` at `<baseURL>/models`, `minimax` at `<baseURL>/v1/models`, `openrouter` at `<baseURL>/models`); `zai`, `minimax`, and `deepseek` overlay live facts on built-in seeds so known models keep reference `cost`, `reasoning_efforts`, context, and modalities, and a missing credential, timeout, non-2xx answer, or unusable listing falls back to the static snapshot while recording `lastError` (the refresh result carries a static-fallback `warning`). `openrouter` keeps upstream model ids with their slash (`anthropic/claude-sonnet-5.5`), so its namespaced ids are `openrouter/<upstream-id>` (for example `openrouter/anthropic/claude-sonnet-5.5`), and it has no static fallback. `providers.<id>.models` overrides replace the live/static listing for `zai`, `minimax`, and `deepseek`. `qoder-agent`, `trae-agent`, and `workbuddy-agent` read `AgentUpstream.listModels` through `AgentCatalogCache` (5-minute TTL). Catalog state is stored through `LlmCatalogBus` in `gateway-catalog.json`; a failed refresh keeps the previous snapshot (or the static fallback for `zai`/`minimax`/`deepseek`) and records `lastError` (shown as `stale` in `/healthz` and `/admin/providers`) until the next successful sync.

`/v1/models` returns `<provider>/<model>` ids with `name`/`display_name`, dual snake/camel fields (`context_window`/`contextWindow`, `max_tokens`/`maxTokens`, `reasoning_efforts`/`reasoningEfforts`), optional `input`, and currency-labeled reference `cost`. Resolution prefers a namespaced id when its provider is enabled; otherwise the whole string is matched as a bare model id (unique hit resolves, multiple hits return 409 `ambiguous_model`, no hit returns 404 `unknown_model`). Disabled providers count as unknown. `hidden` removes a model from lists while keeping it routable; `blocked` rejects execution with 403 `model_not_allowed`.

## Data plane

- `GET /v1/models` and `POST /v1/chat/completions` always require `Authorization: Bearer vk-…`; the store enforces authentication even before the first key exists.
- Standard OpenAI-compatible providers receive the bare model and whitelisted options at `<baseURL>/chat/completions`. SSE bytes pass through unchanged while a read-only usage tap extracts token counts; non-stream JSON passes through; upstream 4xx/5xx status and JSON body are preserved; a client disconnect aborts the upstream request through `res.on("close")` and is logged as `client_aborted`. `opencode-go` sends `x-opencode-session` (client header first, then a generated UUID). `commandcode` sends `CommandCode-Session-Id`: a configured header with that name wins, else the first valid client session header in fallback order (`CommandCode-Session-Id`, `x-claude-code-session-id`, `session-id`, `session_id`, `x-session-affinity`, `x-deepseek-harness-session-id`, `agent-session-id`, `x-session-id`, `x-opencode-session`), then a valid body `user` hint, then a deterministic hash of the first non-empty invalid candidate, otherwise a generated UUID. `/v1/messages` and `/v1/responses` reuse the same resolution through the chat pipeline.
- MiniMax converts OpenAI Chat Completions ↔ Anthropic Messages (system/messages/tools/tool_choice/stop/images, non-stream response, and SSE events). `reasoning_effort` (`minimal|low|medium|high|xhigh|max`) maps to Anthropic extended thinking `{type: "enabled", budget_tokens}` using the fixed ladder `minimal=1024, low=2048, medium=4096, high=8192, xhigh=16384, max=32000`; when `max_tokens` is not greater than the budget it is raised to `budget_tokens + 1024`, thinking-enabled requests omit conflicting `temperature`/`top_p` and forced `tool_choice` (`any`/`tool`) as Anthropic requires, unknown values are ignored, and thinking blocks/deltas surface as `reasoning_content` in non-stream and SSE responses. Upstream 401/403 map to 502 `upstream_auth_failed`.
- Private agent routes call `AgentUpstream.stream()` and translate `AgentDelta` into OpenAI SSE or `chat.completion` (text, `thinking`→`reasoning_content`, tool calls, usage, finish reason, `[DONE]`). Requests support tools, effort, and data-URL images; remote image URLs become placeholder text. Missing credentials return 503 `not_configured`; failures map to HTTP status plus a fixed usage code.

## Keys, admin API, and usage

`gateway-keys.json` stores `{id, key, agent, label, createdAt, allow, revokedAt?}`. Issuance requires an explicit `allow` array (`*`, `provider/*`, exact ids, or `[]` to deny all); the plaintext appears only in the POST response. Revocation is a soft delete and rejects immediately.

Admin endpoints are loopback-only, reject foreign `Origin` headers, and require `Authorization: Bearer <adminKey>` or `x-admin-key` when an admin key is configured: `/admin/keys` (GET/POST/DELETE), `/admin/providers` (GET/POST/PATCH), `/admin/models` (GET/POST/PATCH `hidden`/`blocked`/`alias`/`pinned`/`note`), `/admin/catalog/refresh` (POST), `/admin/overview` (GET), `/admin/usage?days=N` (GET), `/admin/balance` (GET). `/healthz` is unauthenticated and returns `{ok, name, version, providers, keys}` without secrets.

Fixed usage codes: `ok`, `invalid_key`, `model_not_allowed`, `model_not_routed`, `ambiguous_model`, `not_configured`, `upstream_unreachable`, `upstream_auth_failed`, `rate_limited`, `upstream_error`, `client_aborted`, `other`. Each chat call (including auth failures) appends one JSONL row with `t/kid/agent/provider/model/stream/status/code/detail?/ms/firstByteMs/inTok/outTok` and, when a configured price book priced it, `cost: { currency, amountMicros }` (micros = 1/1,000,000 of the currency). Rows without a usable quote (unpriced model, missing tokens, failed call) omit `cost`; rows written before cost fields existed are read as unpriced and never rewritten. Rows never include the virtual key, Authorization, or message content, and write failures never affect responses.

`/admin/usage` keeps its existing fields; `totals` and every `byProvider`/`byModel`/`byAgent` bucket add `costCny` and `costUsd` (sums of integer micros) plus `unpriced` (count of rows with no usable cost). Unpriced rows are never counted as zero cost. `/admin/overview` keeps its existing fields and adds `cost: { days, fromDay, toDay, costCny, costUsd, unpriced }` and `balance` (same shape as `/admin/balance`).

`/admin/balance` reads `deepseek`, `opencode-go`, `commandcode`, `zai`, `minimax`, `openrouter`, `vercel`, and `amr` through their `@matter/llm-balance` adapters; every row carries `billingMode` (`plan` or `payg`) and plan-type rows may carry `plan: { name?, amount?, currency?, interval?, status?, subscribedAt?, renewsAt? }`; OpenRouter reads `/api/v1/credits` `total_credits`/`total_usage` into one USD window with total, used, and remaining. `qoder-agent`, `trae-agent`, and `workbuddy-agent` have no adapter and appear with `available: false` and `reason: "no_adapter"`. The response is `{ checkedAt, providers: [{ provider, displayName, available, currency?, remaining?, total?, used?, resetsAt?, error?, reason?, windows }] }`: top-level money fields come from the primary window (CNY money window preferred, else the first window) and `windows` lists every normalized window (`id/label/unit/currency?/remaining?/total?/used?/resetsAt?`). Credentials resolve through the same environment/`credentials.json`/Keychain/local-login chain as data-plane calls and are never printed or logged. Each provider has an `upstreamTimeoutMs` timeout and failures stay isolated (`reason`: `auth`, `quota`, `upstream-changed`, `network`, or `timeout`). The combined summary is cached for 60 seconds (failures included); balance reads never write JSONL.

Currency policy: the Matter ledger records CNY and OpenCode reports USD, so the gateway never assumes either and never converts without a configured manual `pricing.fx` rate. Each cost carries its quote currency and totals are kept per currency (`costCny`, `costUsd`); a USD book becomes CNY only through a usable `fx` entry, otherwise the quote stays in USD, and any other currency stays unpriced. A missing price is surfaced as `unpriced`, never as zero.

## Credentials

Standard and WorkBuddy credential order: `apiKeyEnv` environment variables → `$dataDir/credentials.json` (0600, `{version:1, keys:{NAME:value}}`) → configured Keychain reference (`security find-generic-password`) → local CLI login state (`opencode-go` OpenCode DB, `commandcode` `~/.commandcode/auth.json` or `authFile`). Qoder and Trae read local login state through their configured paths. Startup preflight never crashes; missing or invalid credentials only mark the provider, and calls return 503 `not_configured`.

## Deployment and verification

See [`docs/cookbook/deploy-llm-gateway.md`](../../../docs/cookbook/deploy-llm-gateway.md), `scripts/llm-gateway.sh`, and `scripts/launchd/com.matter.llm-gateway.plist`. The OpenCode plugin is [`plugins/oc-model-gateway`](../../../plugins/oc-model-gateway/README.md).

`pnpm exec vitest run packages/llm/llm-gateway/tests` covers config, keys, usage, pricing/cost, catalog, standard passthrough, private routes, MiniMax conversion, admin governance, balance aggregation, and CLI (101 tests). `pnpm run smoke:llm-gateway` runs the offline smoke; `pnpm run smoke:llm-gateway -- --live` adds one small real request per provider whose credential is ready.

## Model Experience

#### What the model sees

Nothing directly. The gateway forwards or translates requests built by clients; it does not inject instructions or alter message content except converting remote image URLs to placeholders on private routes.

#### Token effect

None by itself. Token accounting only records upstream-reported usage from responses and SSE events.

#### KV Cache effect

None. The gateway does not add, remove, or reorder cache markers; standard providers receive the client request unchanged apart from the bare model id and stream flag, and protocol conversion reorders content into its target wire shape.

## Known Limitations and Deferred Work

- The gateway owns its own cost and usage path: cost estimates come from `gateway.json` `pricing` books quoted by `@matter/llm-pricing`, balances from `@matter/llm-balance` adapters, and usage is JSONL plus `/admin/usage` aggregation.
- Price books in `gateway.json` are maintained by hand; there is no automatic upstream price refresh.
- Balance endpoints are provider pages that may change shape; an unavailable provider is isolated as `available: false` and its summary stays cached for 60 seconds.
- Private routes support data-URL images only; remote image URLs are placeholders and are not downloaded.
- `zai`, `minimax`, and `deepseek` live listings omit reference prices and capabilities for ids outside the built-in seeds, so live-only models have no `cost` or `reasoning_efforts`.
- The gateway listens on loopback only, has no multi-tenant authorization, and does not defend against a local process that can read the 0600 data directory.
