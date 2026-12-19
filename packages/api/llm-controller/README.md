# @matter/llm-controller

## Summary

Read facade for the LLM settings surface. It joins the catalog bus and accounting service into provider cards, model rows with quotes, the selector projection, balances, usage, and a price-state dashboard. The host syncs OpenCode Go, Command Code, Z.ai Coding Plan, and MiniMax into the catalog, mirrors enabled models into `llm-pi-ai`, and for agent routes registers an `AgentCatalogSource` and projects quota windows into balances. Model-settings changes apply to agent adapters via `setServedModels` and emit `llm/adapters-updated`, keeping the chat selector aligned with this page. It only projects services; it does not compute costs.

## Model Experience

#### What the model sees

Nothing. This is a host-side read model.

#### Token effect

None.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

- The facade returns in-process objects; a remote transport is an assembly concern.
- Provider cards use the current month from the controller clock; a historical month needs an explicit parameter.
- Dashboard price state covers books that exist; models without a book have no quote.
- Agent routes publish a per-model credit multiplier rather than a currency price, so the host stores one `per_credit` book per model with currency `credit`; the model table renders those rows as `×0.5` instead of a currency pair. A route that publishes no multiplier gets no book.
- Command Code models that only answer on `/messages` are excluded, because the managed route declares `openai-completions` for every model.
- The Command Code model listing is public, so its models appear before a key is saved; requests and balance reads need the `COMMAND_CODE_API_KEY` credential. Reasoning levels, input modalities, output caps, and reference prices come from the authenticated `?view=client` listing, so they are absent until that credential resolves.
- A Command Code key read from `~/.commandcode/auth.json` is stored through the credential service when available; the host never patches `process.env`.
- Z.ai Coding Plan and MiniMax list their served models but publish no capability facts, so `plan-source.ts` keeps the membership from each plan's listing endpoint and takes every fact — context, output cap, modalities, reference rates, thinking levels — from the installed pi-ai catalog. A model the catalog does not describe is never served, and a model the plan stopped listing is dropped. An unreachable listing keeps the declared set instead of emptying the route. Reference rates are the vendors' USD list prices, not the subscription price.
- The Z.ai route speaks `openai-completions` at `open.bigmodel.cn/api/coding/paas/v4`; MiniMax speaks `anthropic-messages` at `api.minimaxi.com/anthropic`. Both are subscription routes, so the credential written into `apiKeyEnv` is the plan key the balance adapter reads: `ZAI_CODING_CN_API_KEY`/`ZAI_API_KEY` for Z.ai, `MINIMAX_TOKEN_PLAN_CN_API_KEY`/`MINIMAX_CN_API_KEY`/`MINIMAX_API_KEY` for MiniMax. Credentials resolve through the seam first, then the environment.
- A managed route with no resolvable credential reports no models, because `llm-pi-ai` hides a route whose named key is missing; the provider therefore appears on this page (which reads the catalog) but not in the model selector until a key is stored.
- Provider-specific route, catalog source, account, balance, and credential policy live in `opencode.ts` / `commandcode.ts` / `zai.ts` / `minimax.ts` descriptors; `providers.ts` is the registry the host iterates. The registry is in-package by design: the settings snapshot, enable switches, balance card, and quota rings all read this registry, so a provider loaded outside it would lose its only management surface. Onboarding a vendor is therefore a repository change, not a profile install.
- Agent routes mirror model-settings enable, block, and hide changes to the registered adapter through `setServedModels` and emit `llm/adapters-updated`; they do not write `llm-pi-ai` profiles, and the catalog reads the adapter's full upstream membership so re-enabling can restore a model.
- `@matter/llm-agent` must be mounted before this host reads `ctx.llmAgent`; routes published later are not picked up until restart.
