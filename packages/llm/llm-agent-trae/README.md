# @matter/llm-agent-trae

## Summary

Implements the Trae CN subscription upstream for `@matter/llm-agent`: reads the IDE bridge token, reads the system model catalog from `state.vscdb`, translates DSH messages into Trae's wire shape, parses named SSE events, and normalizes the credits endpoint. Failure classification, retry, stream assembly, and registration stay in `@matter/llm-agent`.

## Configuration

`createTraeUpstream({ home, stateDbPath })` defaults to `~/.trae-cn` and `~/Library/Application Support/Trae CN/User/globalStorage/state.vscdb`. `TRAE_IDE_TOKEN` and `TRAE_HOME` override the bridge path. Chat timing is separate: `timeouts: { connectTimeoutMs, streamIdleTimeoutMs }` bounds the wait for response headers (60 s default) and the longest gap between stream reads (300 s default), so a long answer that keeps producing is never cut short. `timeoutMs` (30 s default) bounds one-shot catalog and quota requests. `TRAE_ROUTE` is the matching `AgentRouteDescriptor` with provider id `trae-agent`. Pass `pool` to inject a custom `AgentAccountPool`; the default is one account.

The bridge file is `trae-ide-token.json`, written by the bundled Trae extension. A token whose JWT `exp` has passed is discarded, so the route is not registered with a dead token.

## Model Experience

#### What the model sees

The caller's system/developer text, user text, assistant text and tool calls, tool results, tool schemas, and the selected reasoning level. Trae-specific headers, request identity (`session_id` / `conversation_id`), and `reasoning_effort_level` are added on the outbound copy only.

#### Token effect

The adapter forwards Trae's prompt/completion/cache counters as the disjoint DSH usage fields; it never estimates missing counts.

#### KV Cache effect

None. Cache traffic is reported through the upstream `token_usage` event; request ordering is unchanged.

## Known Limitations and Deferred Work

- Image parts are sent only for a catalog row that declares `multimodal`; every other model keeps `["text"]`, so the engine projects images to placeholder text before they reach this package. File blocks always become placeholder text.
- Token refresh is not implemented; an expired bridge token is discarded and the user must refresh it through Trae.
- The model catalog reads the local SQLite database read-only. The App keeps two `model_list_map` rows and publishes the current chat list in the solo-agent groups; `TRAE_CATALOG_GROUPS` prefers them and falls back to the legacy `chat_v3` group, taking the first populated one. A rename outside that list still empties the catalog and drops the route.
- Token prices are a maintained table copied from the vendor's billing page (`src/prices.ts`), not a live feed. A model the page prices by context tier uses its lowest tier, and a model the page omits stays unpriced.
- Trae accepts the reasoning field but its effect on reasoning volume is not verified here.
- The request must omit `model_name`; the upstream returns `4023 model unknown` when it is present, so `config_name` is the only model selector.
