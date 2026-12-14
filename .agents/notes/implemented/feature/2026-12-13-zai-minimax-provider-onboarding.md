# Agent Note: Z.ai Coding Plan and MiniMax provider onboarding

Status: implemented

## Problem

The Models settings surface managed only the two providers whose upstream publishes a model listing. Z.ai (智谱 GLM) and MiniMax are first-class coding subscriptions with quota balance adapters and price adapters already present in the LLM domain, but neither appeared in the catalog, the selector, or the account page: neither route had a `ProviderDescriptor`, and the installed pi-ai catalog only supplies defaults once a profile names the route.

The CN coding surfaces are the ones the balance adapters were built for (`open.bigmodel.cn`, `api.minimaxi.com` with the coding/token-plan credentials), so exposing the international routes instead would have split the accounting keys from the routes.

## Decision

- Add two managed descriptors, `zai.ts` and `minimax.ts`, to the `providers.ts` registry. The host iterates the registry, so catalog, account, balance, settings projection, and credential policy come from the descriptors and no host code names either provider.
- Routes are the CN coding surfaces: Z.ai speaks `openai-completions` at `https://open.bigmodel.cn/api/coding/paas/v4`; MiniMax speaks `anthropic-messages` at `https://api.minimaxi.com/anthropic`. The provider ids are the canonical accounting ids `zai` and `minimax`, matching the balance and price adapters.
- Neither vendor publishes model capabilities, but each plan lists the models it serves. `plan-source.ts` takes membership from that listing and every fact — context, output cap, modalities, reference rates, thinking levels — from the installed pi-ai catalog, under the `live` source id. A model the catalog does not describe is never served, so the declaration is per provider and the source answers only for it.
- A model the installed catalog gives no level map (`MiniMax-M3`) keeps the ordinary levels, because the adapter refuses `xhigh` and `max` without one. Levels are never declared beyond what the map supports: Z.ai offers `low`/`high`/`max` only, since the map sends `null` for `off`, `minimal`, `medium`, and `xhigh`. Only `off` may be declared with an empty wire value — it means "send no reasoning option" — so a catalog level that is `null` for any other id is dropped before the profile is written rather than written as an empty value the settings schema rejects.
- Credentials resolve through `ctx.credentials` first, then the environment: `ZAI_CODING_CN_API_KEY`/`ZAI_API_KEY` for Z.ai, `MINIMAX_TOKEN_PLAN_CN_API_KEY`/`MINIMAX_CN_API_KEY`/`MINIMAX_API_KEY` for MiniMax. Both are subscription routes, so `apiKeyEnv` names the plan key — the same ref the balance adapter reads — instead of a separate pay-as-you-go key.
- Accounts are plan subscriptions: Z.ai credits over 5h/week windows, MiniMax remaining percentages over 5h/week windows. Curated `cost` values are the vendors' USD list prices and feed reference price books; they are not the subscription price.

## Alternatives considered

- **Expose `zai-coding-cn` / `minimax-cn` as provider ids.** Those are installed pi-ai route keys, but the accounting layer normalizes them to `zai` / `minimax`; using them would make balance, price, and ledger rows land under provider ids the rest of the domain does not know.
- **Curate the facts by hand.** A hand-written table drifts from the vendor and cannot track a plan that adds or retires a model. Taking membership from the listing and facts from the installed catalog keeps both current, and the source version still moves with the facts hash.
- **Reuse the retired `llm-source-pi-ai` package.** It reads the installed pi-ai catalog, but the catalog package was retired as unused and would tie the managed catalog to the DSH installation rather than to the domain's own facts.
- **Ship each vendor as its own loadable plugin package.** That would follow the `llm-agent-qoder` shape — one profile entry per vendor, `apply(ctx, options)` injecting the descriptors. It is rejected because the Models settings snapshot is built from this package's own registry: a vendor loaded outside it disappears from the settings page along with its enable switches, balance card, and quota rings. Per-vendor unloading is not worth losing the only surface that can manage the provider.

## Consequences

- Both vendors ship inside `@matter/llm-controller`, so onboarding the next vendor is a repository change rather than a profile install; the registry entry and the descriptor module are the whole seam, and no host code changes.
- A plan that retires a model drops it from the catalog after two syncs; a plan that adds one needs an entry in the provider module before it is served, because the installed catalog has to describe it first.
- The USD reference rates are converted at quote time like every other USD book; without a fresh FX rate the quote is marked `fx-missing`.
- Neither upstream exposes a daily usage feed, so both account pages draw their history from this machine's ledger and their rings from the upstream quota endpoints.
- MiniMax's `MiniMax-M2.7` shows no thinking-depth selector because its level map is not published; the runtime default still applies. `MiniMax-M3` keeps the ordinary levels from its installed entry.
