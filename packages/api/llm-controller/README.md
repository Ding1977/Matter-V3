# @dsh/llm-controller

## Summary

Read facade for the LLM settings surface. It joins the catalog bus and accounting service into provider cards, model rows with the current quote, the selector projection, balances, usage series, and a dashboard with price state. It only projects existing services; it does not compute costs, convert currencies, or filter models. The host entry observes the OpenCode Go and Command Code listings, syncs both providers into the catalog, and mirrors their enabled models into the `llm-pi-ai` route settings; Command Code's authenticated client listing also supplies reasoning levels, input modalities, output caps, and reference prices.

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
- Command Code models that only answer on `/messages` are excluded, because the managed route declares `openai-completions` for every model.
- The Command Code model listing is public, so its models appear before a key is saved; requests and balance reads need the `COMMAND_CODE_API_KEY` credential. Reasoning levels, input modalities, output caps, and reference prices come from the authenticated `?view=client` listing, so they are absent until that credential resolves.
- A Command Code key read from `~/.commandcode/auth.json` is stored through the credential service when available; the host never patches `process.env`.
- Provider-specific route, catalog source, account, balance, and credential policy live in `opencode.ts` / `commandcode.ts` descriptors; `providers.ts` is the registry the host iterates.
